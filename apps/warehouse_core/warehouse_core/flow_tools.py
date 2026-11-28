"""Tools that a site owner can attach to a Frappe Flow agent."""
from frappe.flow import ToolContext, tool

from warehouse_core.agent_access import read_records


@tool
def vector_module_records(module: str, reference: str = "", *, ctx: ToolContext) -> list[dict]:
    """Read recent records or one reference in a permitted Vector module.

    Modules: catalog, inventory, sales, fulfillment, billing, reporting,
    purchasing, manufacturing, service, sales_channels, payment_evidence.
    """
    return read_records(module, reference)
