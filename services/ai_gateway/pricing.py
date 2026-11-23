"""Renew the spending gate from the official public Standard pricing tables."""
from decimal import Decimal
from http.client import HTTPException
import re
import sqlite3
from urllib.request import Request, urlopen

from guard import LONG_CONTEXT, LONG_RATES, MODEL, SHORT_RATES

DOCS = "https://developers.openai.com/api/docs"
PRICING_URL = DOCS + "/pricing.md"
MODEL_URL = DOCS + f"/models/{MODEL}.md"
CHECK_INTERVAL = 24 * 3600
RETRY_INTERVAL = 15 * 60


def download(url):
    request = Request(url, headers={"Accept": "text/markdown", "Cache-Control": "no-cache",
                                    "User-Agent": "VectorERP-Pricing/1.0"})
    with urlopen(request, timeout=12) as response:
        if response.geturl() != url or response.headers.get_content_type() != "text/markdown":
            raise ValueError("Unexpected pricing source")
        body = response.read(512_001)
    if len(body) > 512_000:
        raise ValueError("Pricing document too large")
    return body.decode("utf-8")


def standard_rates(markdown):
    _, heading, body = markdown.replace("\r\n", "\n").partition("### Standard pricing data\n")
    if not heading:
        raise ValueError("Standard pricing table missing")
    section = re.split(r"^#{1,3} ", body, maxsplit=1, flags=re.MULTILINE)[0]
    rows = [tuple(cell.strip() for cell in line.strip().strip("|").split("|"))
            for line in section.splitlines() if line.lstrip().startswith("|")]
    if not rows or rows[0][0] != "Model":
        raise ValueError("Standard pricing header missing")
    matches = [row for row in rows[1:] if row[0] == MODEL]
    if len(matches) != 1 or len(matches[0]) != len(rows[0]) or len(set(rows[0])) != len(rows[0]):
        raise ValueError("Model pricing row missing or ambiguous")
    columns = dict(zip(rows[0], matches[0], strict=True))
    bounds = []
    for context in ("Short", "Long"):
        values = [columns.get(f"{context} context {label}", "")
                  for label in ("input", "cached input", "30m write", "output")]
        if any(not re.fullmatch(r"\$[0-9]+(?:\.[0-9]+)?", value) for value in values):
            raise ValueError("Unexpected token pricing")
        bounds.append(tuple(Decimal(value[1:]) * 1000 for value in values))
    return bounds


def refresh(ledger, fetch=download):
    checked = ledger.clock()
    published = standard_rates(fetch(PRICING_URL))
    boundary = re.findall(r"^- Prompts with more than ([0-9]+)K input tokens are priced\b",
                          fetch(MODEL_URL), flags=re.MULTILINE)
    if len(boundary) != 1:
        raise ValueError("Long-context pricing boundary missing or ambiguous")
    # Settlement may use a lower rate than the reservation. Verify each one.
    verified = int(boundary[0]) * 1000 == LONG_CONTEXT and all(
        observed <= ceiling for prices, limits in zip(published, (SHORT_RATES, LONG_RATES), strict=True)
        for observed, ceiling in zip(prices, limits, strict=True))
    ledger.record_pricing(checked, verified)
    return verified


def monitor(ledger, stop):
    while not stop.is_set():
        try:
            verified = refresh(ledger)
            if not verified:
                print("Pricing verification found rates or context rules outside the approved bounds.", flush=True)
        except (OSError, ValueError, HTTPException, sqlite3.Error) as error:
            print(f"Pricing verification unavailable ({type(error).__name__}).", flush=True)
            verified = False
        stop.wait(CHECK_INTERVAL if verified else RETRY_INTERVAL)
