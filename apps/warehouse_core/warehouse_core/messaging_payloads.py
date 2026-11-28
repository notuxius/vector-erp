"""Normalize text messages and verify provider signatures before intake."""
from hashlib import sha256
from hmac import compare_digest, new


def signature_valid(provider, secret, body, headers):
    if not secret:
        return False
    if provider == "Telegram":
        return compare_digest(headers.get("X-Telegram-Bot-Api-Secret-Token", "").encode(), secret.encode())
    digest = new(secret.encode(), body, sha256).hexdigest()
    if provider == "WhatsApp":
        return compare_digest(headers.get("X-Hub-Signature-256", "").encode(), f"sha256={digest}".encode())
    if provider == "Viber":
        return compare_digest(headers.get("X-Viber-Content-Signature", "").encode(), digest.encode())
    return False


def _message(reference, conversation, sender, text):
    if reference is None or conversation is None or not isinstance(text, str) or not text.strip():
        return []
    return [{
        "reference": str(reference), "conversation_id": str(conversation)[:140],
        "sender_name": str(sender or "")[:140], "message_text": text[:16000],
    }]


def inbound_text(provider, payload, account=None):
    if provider == "Telegram":
        message = payload.get("message", {})
        chat = message.get("chat", {})
        sender = message.get("from", {})
        if chat.get("type") == "private" and not sender.get("is_bot"):
            return _message(payload.get("update_id"), chat.get("id"), sender.get("first_name"), message.get("text"))
        return []
    if provider == "Viber":
        message, sender = payload.get("message", {}), payload.get("sender", {})
        if payload.get("event") == "message" and message.get("type") == "text":
            return _message(payload.get("message_token"), sender.get("id"), sender.get("name"), message.get("text"))
        return []
    if provider != "WhatsApp" or payload.get("object") != "whatsapp_business_account":
        return []

    rows = []
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            if change.get("field") != "messages" or value.get("metadata", {}).get("phone_number_id") != account:
                continue
            names = {contact.get("wa_id"): contact.get("profile", {}).get("name")
                     for contact in value.get("contacts", [])}
            for message in value.get("messages", []):
                if message.get("type") == "text":
                    sender = message.get("from")
                    rows.extend(_message(message.get("id"), sender, names.get(sender), message.get("text", {}).get("body")))
    return rows
