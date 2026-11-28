"""Read the seller's recent orders through the official Prom.ua API."""
import re
from datetime import datetime, time, timedelta
from decimal import Decimal

import requests

ORDERS_URL = "https://my.prom.ua/api/v1/orders/list"
PAGE_SIZE = 50
PAGES_PER_RUN = 4


def parse_orders(response):
    if not isinstance(response, dict) or not isinstance(response.get("orders"), list):
        raise ValueError("Invalid Prom order response")
    orders = {}
    for order in response["orders"]:
        order_id = order["id"]
        reference = str(order_id)
        if type(order_id) is not int or order_id <= 0 or reference in orders:
            raise ValueError("Invalid or duplicate Prom order ID")
        orders[reference] = {
            "source": "Prom.ua", "external_customer": order.get("client_id"),
            "source_status": order.get("status"), "expected_total": order.get("full_price"),
            "delivery_address": order.get("delivery_address"),
            "items": [{
                "item_code": str(row.get("sku") or row.get("external_id") or ""),
                "source_item": row.get("id"), "quantity": row.get("quantity"),
                "rate": row.get("price"),
            } for row in order["products"]],
        }
    return orders


def amount(value):
    match = re.fullmatch(r"([0-9]+(?:[.,][0-9]{1,6})?)\s*(?:₴|грн\.?|UAH)?", str(value).strip())
    if not match:
        raise ValueError("Unsupported Prom order amount")
    return str(Decimal(match[1].replace(",", ".")))


def fetch_recent(token):
    return fetch_page(token, {"limit": PAGE_SIZE, "sort_dir": "desc"})


def fetch_page(token, params):
    response = requests.get(ORDERS_URL, headers={"Authorization": f"Bearer {token}"},
                            params=params, timeout=15, allow_redirects=False)
    response.raise_for_status()
    if response.status_code != 200:
        raise ValueError("Unexpected Prom status")
    return parse_orders(response.json())


def fetch_changes(token, state, start_date, now):
    """Fetch bounded pages, resuming within the same UTC window after a large batch."""
    start = datetime.combine(start_date, time.min)
    checkpoint = datetime.fromisoformat(state["checkpoint"]) if state.get("checkpoint") else start
    window_end = (datetime.fromisoformat(state["window_end"]) if state.get("window_end")
                  else min(now - timedelta(minutes=1), checkpoint + timedelta(days=1)))
    if window_end <= checkpoint:
        return {}, state

    window_start = max(start, checkpoint - timedelta(minutes=2))
    params = {"limit": PAGE_SIZE, "sort_dir": "desc", "last_modified_from": window_start.isoformat(),
              "last_modified_to": window_end.isoformat()}
    if state.get("last_id") is not None:
        params["last_id"] = state["last_id"]
    orders = {}
    for _ in range(PAGES_PER_RUN):
        page = fetch_page(token, params)
        ids = [int(reference) for reference in page]
        if any(order_id <= 0 or order_id > params.get("last_id", order_id) for order_id in ids):
            raise ValueError("Invalid Prom order page")
        orders.update(page)
        if len(page) < PAGE_SIZE or min(ids) == 1:
            return orders, {"checkpoint": window_end.isoformat()}
        params["last_id"] = min(ids) - 1
    return orders, {"checkpoint": checkpoint.isoformat(), "window_end": window_end.isoformat(),
                    "last_id": params["last_id"]}
