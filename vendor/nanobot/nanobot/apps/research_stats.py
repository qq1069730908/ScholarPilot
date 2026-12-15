"""Local MCP for descriptive statistics of experimental measurements."""
import math
import statistics
from mcp.server.fastmcp import FastMCP

server = FastMCP("research-stats")


@server.tool()
def describe_measurements(values: list[float]) -> dict:
    """Describe a nonempty series of finite measurements. SD is the sample SD (n-1)."""
    if not values or not all(math.isfinite(value) for value in values):
        raise ValueError("Provide at least one measurement, and only finite numbers.")
    return {
        "count": len(values), "mean": statistics.mean(values),
        "minimum": min(values), "maximum": max(values),
        "sample_sd": statistics.stdev(values) if len(values) > 1 else None,
    }


if __name__ == "__main__":
    server.run()
