"""Cent-accurate earning and cumulative return calculations for the POS pilot."""

from decimal import ROUND_HALF_UP, Decimal


def decimal(value):
    return Decimal(str(value or 0))


def rounded(value):
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def cents(value):
    return rounded(decimal(value) * 100)


def earn(basis, rate):
    return rounded(sum(line["cents"] for line in basis.values()) * decimal(rate) / 100)


def reversed_earn(basis, quantities, rate):
    subtotal = Decimal(0)
    for key, quantity in quantities.items():
        line = basis[key]
        original_qty = decimal(line["qty"])
        if not 0 <= quantity <= original_qty:
            raise ValueError("Return quantity outside the original sale")
        subtotal += line["cents"] * quantity / original_qty
    return rounded(subtotal * decimal(rate) / 100)
