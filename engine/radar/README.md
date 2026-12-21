# Radar pools

Four physical radar Workers execute 70 logical tasks: five IP radars and five DNS radars per core across seven cores. Each core routes those tasks into six logical radar stores: IP stores 1–3 and DNS stores 4–6. The store assignment is deterministic and persisted with each result.

DNS evidence is queried from Cloudflare, Google, Quad9, AdGuard and OpenDNS over DNS-over-HTTPS. IP candidates are deduplicated and checked for TCP/443 reachability before ranking. Results are written to the dedicated radar D1 database with a five-minute freshness window used by config generation. If no recent radar evidence exists, the engine falls back to its normal DNS resolution path.

Each radar Worker accepts a maximum of four tasks per invocation to keep subrequest usage bounded. Internal endpoints require a shared secret and task-to-pool assignment is validated server-side.
