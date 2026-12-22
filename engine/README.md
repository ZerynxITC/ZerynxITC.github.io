# ZERYNX CORE i7 multi ultra

The feature branch contains the complete staging topology design and code for 20 main Workers plus five recovery Workers. See cluster/README.md for the 20-worker layout and storage design, and recovery/README.md for the independent 1101 recovery plane.

The seven core Workers each bind to three shared D1 databases (main, radar, telemetry) and two shared KV namespaces (BOT_STATE and RATE_LIMIT). The three physical D1 databases stay within the Cloudflare Free account limit of ten; creating 21 physical D1 databases would exceed that limit.
