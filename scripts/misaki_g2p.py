#!/usr/bin/env python3
"""Misaki English G2P for Kokoro.

One JSON object per line on stdin, one JSON object per line on stdout.
`python scripts/misaki_g2p.py --check` loads the models, phonemizes a
sample, prints one JSON object, and exits. Used by setup and doctor.

Kokoro's own pipeline uses misaki.en.G2P with an eSpeak fallback for
out-of-dictionary words. This is that pipeline, without the neural
fallback model (trf=False, EspeakFallback), which is also what the
official Kokoro Python package does.
"""

import json
import sys

MISAKI_REV = "fba1236595f2d2bf21d414ba6e57d25256afada3"


def shim_torch_jit():
    """Torch 2.16 dropped torch.jit.script. spaCy still imports the optional
    curated-transformer extra while loading any model, and that extra
    decorates a class with torch.jit.script. We never run that extra
    (trf=False). If the decorator is gone, make it a no-op so the small
    English model can load."""
    import torch

    if hasattr(torch.jit, "script"):
        return
    def _script(obj=None, *_args, **_kwargs):
        if obj is None:
            return lambda fn: fn
        return obj
    torch.jit.script = _script


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def build_g2p(british):
    shim_torch_jit()
    from misaki import en, espeak

    fallback = espeak.EspeakFallback(british=british)
    # unk='' drops a token Misaki and eSpeak both cannot say, instead of
    # inserting a character Kokoro cannot speak. eSpeak covers normal
    # out-of-dictionary English, so this is rare.
    return en.G2P(trf=False, british=british, fallback=fallback, unk="")


def phonemize(g2p, text):
    phonemes, _tokens = g2p(text)
    return (phonemes or "").strip()


def check():
    import misaki
    import spacy

    if not spacy.util.is_package("en_core_web_sm"):
        emit({"ok": False, "error": "spaCy model en_core_web_sm is not installed"})
        return 1
    try:
        g2p = build_g2p(False)
        sample = phonemize(g2p, "The year is 2024.")
    except Exception as exc:
        emit({"ok": False, "error": str(exc)})
        return 1
    if "twˈɛnti" not in sample:
        emit({"ok": False, "error": f"unexpected phonemes: {sample}"})
        return 1
    emit({
        "ok": True,
        "version": misaki.__version__,
        "revision": MISAKI_REV,
        "espeak": True,
        "spacy": "en_core_web_sm",
        "sample": sample,
    })
    return 0


def serve():
    import misaki

    g2ps = {}

    def get(british):
        key = bool(british)
        if key not in g2ps:
            g2ps[key] = build_g2p(key)
        return g2ps[key]

    try:
        get(False)
    except Exception as exc:
        emit({"ready": False, "error": str(exc)})
        return 1

    emit({
        "ready": True,
        "version": misaki.__version__,
        "revision": MISAKI_REV,
        "espeak": True,
        "spacy": "en_core_web_sm",
    })

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            emit({"ok": False, "error": f"bad json: {exc}"})
            continue
        req_id = msg.get("id")
        cmd = msg.get("cmd")
        try:
            if cmd == "phonemize":
                text = msg.get("text")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("text must be a non-empty string")
                phonemes = phonemize(get(bool(msg.get("british"))), text)
                emit({"id": req_id, "ok": True, "phonemes": phonemes})
            elif cmd == "status":
                emit({
                    "id": req_id,
                    "ok": True,
                    "version": misaki.__version__,
                    "revision": MISAKI_REV,
                    "loaded": ["gb" if k else "us" for k in g2ps],
                })
            else:
                raise ValueError(f"unknown command {cmd!r}")
        except Exception as exc:
            emit({"id": req_id, "ok": False, "error": str(exc)})
    return 0


def main():
    sys.stdout.reconfigure(line_buffering=True)
    if "--check" in sys.argv:
        sys.exit(check())
    sys.exit(serve())


if __name__ == "__main__":
    main()
