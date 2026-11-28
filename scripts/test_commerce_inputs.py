"""Offline checks for data entering the automation workflows."""
import hashlib
import hmac
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps/warehouse_core"))

from warehouse_core.commerce_csv import COLUMNS, parse_orders
from warehouse_core.messaging_payloads import inbound_text, signature_valid


class CommerceInputTests(unittest.TestCase):
    def test_grouped_csv_normalizes_amounts(self):
        text = ",".join(COLUMNS) + "\nA,CUSTOMER,SKU1,1.0,12.00,24,2026-12-01\nA,CUSTOMER,SKU2,1,12,24.0,2026-12-01"
        order = parse_orders(text)["A"]
        self.assertEqual(order["expected_total"], "24")
        self.assertEqual(order["items"][0], {"item_code": "SKU1", "quantity": "1", "rate": "12"})
        self.assertEqual(len(order["items"]), 2)

    def test_csv_rejects_unusable_input(self):
        for quantity, rate, date in [(0, 1, "2026-12-01"), (1, "NaN", "2026-12-01"),
                                     (1, "1e-999999999", "2026-12-01"), (1, 1, "invalid")]:
            with self.subTest(quantity=quantity, rate=rate, date=date), self.assertRaises(ValueError):
                parse_orders(",".join(COLUMNS) + f"\nA,CUSTOMER,SKU,{quantity},{rate},1,{date}")

    def test_signed_webhook_payloads(self):
        body = b'{"test":true}'
        digest = hmac.new(b"fixture-token", body, hashlib.sha256).hexdigest()
        signatures = {
            "Telegram": {"X-Telegram-Bot-Api-Secret-Token": "fixture-token"},
            "WhatsApp": {"X-Hub-Signature-256": f"sha256={digest}"},
            "Viber": {"X-Viber-Content-Signature": digest},
        }
        for provider, headers in signatures.items():
            with self.subTest(provider=provider):
                self.assertTrue(signature_valid(provider, "fixture-token", body, headers))
                self.assertFalse(signature_valid(provider, "wrong-token", body, headers))

    def test_whatsapp_is_scoped_to_approved_number(self):
        payload = {"object": "whatsapp_business_account", "entry": [{"changes": [{"field": "messages", "value": {
            "metadata": {"phone_number_id": "ID-1"}, "messages": [
                {"id": "fixture-message", "from": "123", "type": "text", "text": {"body": "Hello"}},
            ],
        }}]}]}
        self.assertEqual(inbound_text("WhatsApp", payload, "ID-2"), [])
        self.assertEqual(inbound_text("WhatsApp", payload, "ID-1")[0]["reference"], "fixture-message")

    def test_private_telegram_and_viber_text_messages(self):
        telegram = {"update_id": 12, "message": {"chat": {"id": 123, "type": "private"}, "text": "Hello"}}
        self.assertEqual(inbound_text("Telegram", telegram)[0]["reference"], "12")
        telegram["message"]["chat"]["type"] = "group"
        self.assertFalse(inbound_text("Telegram", telegram))
        viber = {"message_token": 456, "event": "message", "sender": {"id": "fixture-user"},
                 "message": {"type": "text", "text": "Hello"}}
        self.assertEqual(inbound_text("Viber", viber)[0]["conversation_id"], "fixture-user")


if __name__ == "__main__":
    unittest.main()
