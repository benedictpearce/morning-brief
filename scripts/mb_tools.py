#!/usr/bin/env python3
"""Morning Brief helper tools (used by the scheduled task; not part of the website).

  extract FILE... --out DIR   Turn saved Gmail get_thread JSON into clean text.
                              WSJ/Reuters links are decoded to the real article URL;
                              tracking links that can't be decoded (NYT, The Lawyer,
                              Economist...) become a safe search link built from the
                              link text, or are dropped. Text is written to DIR.
  check EDITION --sources DIR Validate a new edition before publishing. Exits 1 on
                              any hard failure (bad quote, tracking link, >13 items,
                              missing fields); prints warnings for length.
  pages SHA                   Wait for the GitHub Pages deploy of commit SHA and
                              report success/failure (exit 1 on failure/timeout).
"""
import base64, glob, json, os, re, subprocess, sys, time, urllib.parse

REAL_HOSTS = ("wsj.com", "reuters.com", "nytimes.com", "economist.com", "thelawyer.com",
              "mckinsey.com", "bain.com", "bcg.com", "ft.com", "theguardian.com",
              "bbc.co.uk", "bbc.com", "politico.eu", "politico.com", "consultancy.uk",
              "bloomberg.com", "barrons.com", "iea.org", "duckduckgo.com")
TRACKING = ("trk.wsj.com", "newslink.reuters.com", "nl.nytimes.com", "r.mail.",
            "click.e.economist.com", "sli.reutersmedia.net", "doubleclick.net",
            "mailchi.mp", "list-manage.com", "/click", "unsubscribe", "email=",
            "hash=", "liveintent.com")
SEARCH_SITE = {"nytimes.com": "nytimes.com", "thelawyer.com": "thelawyer.com",
               "economist.com": "economist.com"}


def search_url(text, site):
    text = " ".join(text.split()[:12])
    q = f"site:{site} {text}".strip()
    return "https://duckduckgo.com/?q=" + urllib.parse.quote_plus(q)


def decode(u):
    """Return the real article URL hidden in a tracking link, or None."""
    for seg in re.split(r"[/?&=]", u):
        if len(seg) > 16 and re.fullmatch(r"[A-Za-z0-9_\-+]+={0,2}", seg):
            try:
                s = base64.urlsafe_b64decode(seg + "=" * (-len(seg) % 4)).decode("utf-8", "ignore")
            except Exception:
                continue
            if s.startswith("https://"):
                return s.split("?")[0]
    return None


def is_tracking(u):
    return any(t in u for t in TRACKING)


def clean_link(text, u, sender_site):
    text = re.sub(r"[*_#]", "", text).strip()
    if not is_tracking(u):
        return f"{text} <{u}>" if text else f"<{u}>"
    real = decode(u)
    if real and not is_tracking(real):
        return f"{text} <{real}>" if text else f"<{real}>"
    if sender_site and len(text.split()) >= 4:
        return f"{text} <{search_url(text, sender_site)}>"
    return text


def extract(files, out):
    os.makedirs(out, exist_ok=True)
    for f in files:
        j = json.load(open(f))
        for m in j.get("messages", []):
            name = m["addressDisplayNames"][0]["displayName"] if m.get("addressDisplayNames") else m.get("sender", "")
            sender = m.get("sender", "")
            site = next((v for k, v in SEARCH_SITE.items() if k.split(".")[0] in sender), None)
            b = m.get("plaintextBody", "")
            b = re.sub(r"\[([^\]]*)\]\((https?://[^)\s]+)[^)]*\)", lambda x: clean_link(x.group(1), x.group(2), site), b)
            b = re.sub(r"https?://\S*(?:" + "|".join(re.escape(t) for t in TRACKING) + r")\S*", "", b)
            b = re.sub(r"<(?!https?://)[a-z][^>]*>", "", b)  # stray html
            b = re.sub(r"(\s*\|\s*)+", " | ", b)
            b = re.sub(r"[ \t]+", " ", b)
            b = re.sub(r"\n{3,}", "\n\n", b)
            fn = os.path.join(out, m["id"] + ".txt")
            open(fn, "w").write(f"{name} :: {m.get('subject','')} :: {m.get('date','')}\n{b}")
            print(fn, len(b), name)


def norm(s):
    s = re.sub(r"\s*<https?://[^>]+>", "", s)
    s = s.replace("*", "")
    return re.sub(r"\s+", " ", s)


def check(path, sources):
    ed = json.load(open(path))
    if isinstance(ed, list):
        ed = ed[0]
    src = norm("\n".join(open(f).read() for f in glob.glob(os.path.join(sources, "*.txt"))))
    errors, warns, words, items = [], [], 0, 0
    for key in ("id", "date", "kind", "minutes", "inbox", "updated", "glance", "sections", "feeds"):
        if key not in ed:
            errors.append(f"missing field {key}")

    def chk_url(u, where):
        if not u:
            return
        if not u.startswith("https://"):
            errors.append(f"{where}: url not https: {u[:80]}")
        host = urllib.parse.urlparse(u).netloc
        if is_tracking(u):
            errors.append(f"{where}: tracking link must not be published: {u[:80]}")
        elif not any(host == h or host.endswith("." + h) for h in REAL_HOSTS):
            warns.append(f"{where}: unfamiliar host {host}")

    keys = set()
    for s in ed.get("sections", []):
        for i in s["items"]:
            items += 1
            k = i.get("k", "?")
            if k in keys:
                errors.append(f"duplicate key {k}")
            keys.add(k)
            for f in ("k", "h", "s", "facts", "story", "takeaways", "why", "sources", "url"):
                if not i.get(f):
                    errors.append(f"{k}: missing {f}")
            q = i.get("quote")
            if q:
                if len(q[0].split()) >= 15:
                    errors.append(f"{k}: quote has 15+ words")
                if norm(q[0]) not in src:
                    errors.append(f"{k}: quote not found verbatim in sources: {q[0]}")
            chk_url(i.get("url"), k)
            sw = sum(len(p.split()) for p in i.get("story", []))
            n_src = len([x for x in i.get("sources", "").split("·") if x.strip()])
            if n_src == 1 and sw > 200:
                warns.append(f"{k}: single-source story is {sw} words (aim for ~80-150 unless the source is long)")
            words += sw + sum(len(t.split()) for t in i.get("takeaways", [])) + len(i.get("facts", "").split())
        words += len(s.get("quick", "").split())
    chk_url((ed.get("save") or {}).get("url"), "save")
    gkeys = {g[2] for g in ed.get("glance", []) if len(g) > 2}
    for g in gkeys - keys:
        errors.append(f"glance points to unknown story {g}")
    if items > 13:
        errors.append(f"{items} stories: cap is 13")
    if ed.get("kind") == "daily" and words > 5500:
        warns.append(f"about {words} words: over the 5,500 target, trim")
    for w in warns:
        print("WARN ", w)
    for e in errors:
        print("ERROR", e)
    print(f"{items} stories, ~{words} words, {len(errors)} errors, {len(warns)} warnings")
    sys.exit(1 if errors else 0)


def pages(sha, timeout=420):
    end = time.time() + timeout
    while time.time() < end:
        r = subprocess.run(["gh", "api", "repos/benedictpearce/morning-brief/actions/runs?per_page=5"],
                           capture_output=True, text=True)
        if r.returncode == 0:
            for run in json.loads(r.stdout).get("workflow_runs", []):
                if run["head_sha"].startswith(sha) and run["status"] == "completed":
                    print("pages", run["conclusion"])
                    sys.exit(0 if run["conclusion"] == "success" else 1)
        time.sleep(30)
    print("pages timeout: no completed deploy for", sha)
    sys.exit(1)


if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        print(__doc__); sys.exit(2)
    if a[0] == "extract":
        out = a[a.index("--out") + 1]
        extract([x for x in a[1:] if x not in ("--out", out)], out)
    elif a[0] == "check":
        check(a[1], a[a.index("--sources") + 1])
    elif a[0] == "pages":
        pages(a[1])
    else:
        print(__doc__); sys.exit(2)
