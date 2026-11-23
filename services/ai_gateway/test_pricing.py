from pathlib import Path
import tempfile
import unittest
from urllib.error import URLError

from guard import Blocked, Ledger, MODEL, PRICE_VALIDITY, USD
from pricing import MODEL_URL, PRICING_URL, refresh

STANDARD = f"""### Standard pricing data

| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| {MODEL} | $0.10 | $0.50 | $0.01 | $0.125 | $0.25 | $0.20 | $0.75 | $0.02 | $0.25 | $0.50 |

### Batch pricing data

| {MODEL} | $0.05 | $0.25 |
"""
MODEL_PRICING = "- Prompts with more than 272K input tokens are priced at long-context rates."


class PricingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = str(Path(self.temp.name) / "ledger.sqlite3")
        self.now = 1_800_000_000
        self.ledger = Ledger(self.path, lambda: self.now)
        self.ledger.snapshot({"period": "pilot", "allowance": 7 * USD})
        self.docs = {PRICING_URL: STANDARD, MODEL_URL: MODEL_PRICING}

    def verify(self):
        return refresh(self.ledger, self.docs.__getitem__)

    def test_bootstrap_remains_disabled_and_renewal_survives_restart(self):
        with self.assertRaisesRegex(Blocked, "pricing_needs_verification"):
            self.ledger.enable()
        self.assertTrue(self.verify())
        self.assertFalse(self.ledger.status()["enabled"])
        self.ledger.enable()
        old_expiry = self.ledger.status()["pricing_valid_until"]
        self.now += PRICE_VALIDITY - 3600
        self.assertTrue(self.verify())
        self.now = old_expiry + 1
        restarted = Ledger(self.path, lambda: self.now)
        self.assertTrue(restarted.status()["can_request"])
        self.assertGreater(restarted.status()["pricing_valid_until"], old_expiry)

    def test_unavailable_source_retries_without_extending_the_last_verification(self):
        self.assertTrue(self.verify())
        self.ledger.enable()
        expires = self.now + PRICE_VALIDITY

        def unreachable(_):
            raise URLError("unavailable")

        self.now += 3600
        with self.assertRaises(URLError):
            refresh(self.ledger, unreachable)
        self.assertEqual(self.ledger.status()["pricing_valid_until"], expires)
        self.now = expires
        with self.assertRaisesRegex(Blocked, "pricing_needs_verification"):
            self.ledger.reserve(1)
        self.assertTrue(self.verify())
        self.assertTrue(self.ledger.status()["can_request"])

    def test_higher_settlement_rate_or_changed_context_blocks_immediately(self):
        self.assertTrue(self.verify())
        self.ledger.enable()
        for pricing, model in ((STANDARD.replace("$0.10", "$0.11"), MODEL_PRICING),
                               (STANDARD, MODEL_PRICING.replace("272K", "128K"))):
            with self.subTest(pricing=pricing, model=model):
                self.now += 1
                self.docs.update({PRICING_URL: pricing, MODEL_URL: model})
                self.assertFalse(self.verify())
                self.assertEqual(self.ledger.status()["block_reason"], "pricing_needs_verification")
                self.docs.update({PRICING_URL: STANDARD, MODEL_URL: MODEL_PRICING})
                self.now += 1
                self.assertTrue(self.verify())

    def test_parser_never_substitutes_other_pricing_tiers(self):
        self.docs[PRICING_URL] = STANDARD.replace("Standard pricing data", "Fast pricing data")
        with self.assertRaisesRegex(ValueError, "Standard pricing table missing"):
            self.verify()
        self.assertIsNone(self.ledger.status()["pricing_valid_until"])
