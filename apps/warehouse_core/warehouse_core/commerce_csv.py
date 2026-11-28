"""Parse grouped sales orders from the Vector CSV intake format."""
import csv
import io
from datetime import date
from decimal import Decimal, InvalidOperation

COLUMNS = ("order_id", "customer", "item_code", "quantity", "rate", "expected_total", "delivery_date")


def _number(value, minimum):
    result = Decimal(value)
    if (not result.is_finite() or result < minimum or result >= 10**12
            or result.as_tuple().exponent < -6):
        raise ValueError
    return format(result.normalize(), "f")


def parse_orders(content):
    if not isinstance(content, str) or len(content) > 250_000:
        raise ValueError("Invalid import size.")
    reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")), strict=True)
    if not reader.fieldnames or sorted(reader.fieldnames) != sorted(COLUMNS):
        raise ValueError("The CSV header must match the Vector order template.")
    orders = {}
    for line, row in enumerate(reader, 2):
        try:
            if line > 501 or None in row or any(value is None for value in row.values()):
                raise ValueError
            reference, customer, code = (row[field].strip() for field in COLUMNS[:3])
            if any(not value or len(value) > 140 for value in (reference, customer, code)):
                raise ValueError
            details = {
                "customer": customer,
                "expected_total": _number(row["expected_total"], 0),
                "delivery_date": date.fromisoformat(row["delivery_date"].strip()).isoformat(),
            }
            item = {
                "item_code": code,
                "quantity": _number(row["quantity"], Decimal("0.000001")),
                "rate": _number(row["rate"], 0),
            }
            order = orders.setdefault(reference, {**details, "items": []})
            if any(order[field] != value for field, value in details.items()):
                raise ValueError
            order["items"].append(item)
        except (InvalidOperation, ValueError) as error:
            raise ValueError("Invalid order data on CSV row {0}.", line) from error
    if not orders:
        raise ValueError("The CSV contains no orders.")
    return orders
