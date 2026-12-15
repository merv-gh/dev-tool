"""Recover a missing dt OpenAPI document without replaying a tool call."""
import asyncio
import logging

log = logging.getLogger("dt.discovery")


def guarded_discovery(load):
    async def discover(servers):
        result = await load(servers)
        for index, connection in enumerate(servers or []):
            if (connection.get("info") or {}).get("id") != "dt":
                continue
            if (connection.get("type", "openapi") != "openapi"
                    or connection.get("spec_type", "url") != "url"
                    or not (connection.get("config") or {}).get("enable")):
                continue
            # A present, empty schema may be the result of explicit grants.
            # Never substitute previously cached tools or another connection.
            if any(row.get("idx") == index and row.get("id") == "dt" for row in result):
                continue
            log.warning("dt discovery missing at connection %d, retrying schema read once", index)
            await asyncio.sleep(0.25)
            try:
                retry = await asyncio.wait_for(load([connection]), timeout=4)
            except Exception as exc:
                log.warning("dt schema retry failed (%s)", type(exc).__name__)
                continue
            if len(retry) != 1 or retry[0].get("id") != "dt":
                log.warning("dt schema still unavailable at connection %d", index)
                continue
            result = sorted([*result, dict(retry[0], idx=index)], key=lambda row: row["idx"])
            log.info("dt discovery restored at connection %d with %d tools", index, len(retry[0].get("specs", [])))
        return result

    return discover
