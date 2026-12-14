# Backhaul design engineering notes

## Scope and confidence

The Backhaul Design Studio is preliminary planning assistance. A GREEN result is not a final RF approval; link budget, propagation, rain fade, receiver sensitivity, fade margin and availability remain Pathloss work. The loaded `Frequencies_OTA.csv` is the source for OTA raster rows, including E-band. A raster row is not proof that a site allocation is granted or coordinated. The TX-line-loss helper reports only a single-path allowance from the company table and does not calculate received signal level or an end-to-end link budget.

The app contains a data-driven equipment ruleset in `static/js/backhaul_data.js`. It explicitly leaves many band, channel-spacing, modulation, board, license and generation combinations unknown. Values labelled “verified with conditions” in that ruleset are not a substitute for traceable model/release documentation; deployment engineering must supply the exact part number, hardware revision and software release.

## Implemented changes

| File | Change | Effect |
| --- | --- | --- |
| `parser.py` | Normalize 11 GHz and 10.6–11.799 GHz NE frequency values to band 11. | Enables 11 GHz frequency inference and OTA plan attachment. |
| `parser.py`, `static/js/backhaul.js`, `static/js/backhaul_data.js` | Keep Nokia link configuration separate from XPIC polarization; identify XPIC only from an explicit XPIC configuration for Nokia. | Prevents `1+0`, `1+1` and `2+0` Nokia configurations from being counted as XPIC in capacity and upgrade checks. |
| `static/js/app.js`, `static/js/backhaul.js`, `static/css/style.css` | Add 11 GHz to dashboard ordering, labels, color classes and Backhaul frequency chips. | Keeps 11 GHz visible and consistently styled in frontend filters, charts and design views. |
| `static/js/backhaul.js` | Keep candidate bands when the distance reference has no antenna row or no listed dish covers the entered distance; show explicit antenna-sizing and Pathloss verification guidance. | Missing planning references are treated as unknown, not as proof that a band is infeasible. |
| `static/js/link_table.js` | Show sink receive power from the sink endpoint field. | Prevents expanded sink details from repeating source receive power. |
| `parser.py`, `test_freq_analysis.py` | Keep missing congestion drop/range fields unknown and separate unavailable utilization from no traffic. | Preserves valid utilization and throughput when optional report fields are blank. |
| `static/js/backhaul_data.js` | Add a structured SDB evaluator that distinguishes unsupported vendor combinations, missing input, verified input, capacities, and common-band fallback. Parse BPSK separately from QPSK. | Prevents BPSK from being lost and prevents an equipment pair alone from being labelled a verified SDB solution. |
| `static/js/backhaul.js`, `templates/index.html`, `static/css/style.css` | Simplify New Link Design to site, distance, traffic/capacity, optional opposite site and vendor; prefill supported band/CS/channel/radio suggestions while preserving manual edits. Rank short-hop candidates toward higher practical common bands, use the opposite site's modal frequency as a preference, select the smallest listed antenna per band, and keep Huawei 42 GHz out of automatic selection. E-band remains SDB-only. | Implements the requested company planning heuristics without asserting RF feasibility; unknown Nokia mappings and board/modulation selections remain manual verification items. |
| `static/js/backhaul_data.js`, `static/js/backhaul.js`, `test_backhaul_engine.cjs` | Add the user-provided exact frequency/antenna attenuation table, fixed 0.5 dB connector allowance, and XMC-5D/XMC-5D Pro and E-band connector-only exceptions. | Reports a single TX-path allowance only. Missing combinations are unknown (no interpolation); total RSL, two-end aggregation, fade margin and availability are not calculated. |
| `templates/index.html`, `static/js/app.js`, `static/css/style.css` | Make Data readiness a disclosure that opens while a core source is missing and collapses once both are loaded; remove the duplicate Manage reports action. | Keeps the readiness summary compact after reports are available while allowing users to reopen it. |
| `static/js/backhaul.js`, `templates/index.html` | Add explicit software-upgrade busy-hour demand and source/period inputs. | Compares that separately entered measurement only against a labelled planning estimate; never derives demand from link level, radio capacity or neighboring links. |
| `templates/index.html`, `static/css/style.css`, `static/js/backhaul.js`, `static/js/backhaul_data.js` | Group SDB controls in a responsive dual-member panel and make endpoints/member roles easier to scan. Add E-band-only warning and direct switch to SDB. Add separate endpoint radio/component selectors and endpoint site pair for E-band, OTA spacing/channel, explicit master endpoint, allocation attestation, capacity/system-limit inputs and verification flags. | Rejects different common/E-band endpoint pairs and conventional hardware proposed on E-band; usable aggregate remains unknown until member channels/allocation/route and platform/system limits are verified. The app advises SDB with common-band fallback, never E-band-only. |
| `test_alpha_design.py`, `test_freq_analysis.py` | Cover SDB UI presence, E-band raster availability and 11 GHz normalization. | Protects the critical new paths. |

The common member can be selected from the ordinary OTA band, channel spacing and duplex controls. The separate E-band channel is selected from E-band rows in `Frequencies_OTA.csv`. The app does not equate those rows with a granted allocation. E-band product identifiers are shown as inventory identifiers because some identifiers’ product roles are not established.

## Equipment compatibility audit

`UNKNOWN` means the available project data does not establish a deployable capability. The model catalog itself provides selected conditional family statements, but not a complete model + revision + software matrix.

| Vendor / model | Verified bands / CS | Modulation / board / XPIC | E-band / SDB / dependencies | Confidence |
| --- | --- | --- | --- | --- |
| Huawei XMC-2 | UNKNOWN | UNKNOWN | E-band/SDB UNKNOWN; board, release, license UNKNOWN | REQUIRES_VERIFICATION |
| Huawei XMC-3 | UNKNOWN | 112 MHz variant dependent; other support UNKNOWN | E-band/SDB UNKNOWN; board and release dependent | Conditional, exact variant required |
| Huawei XMC-3E | UNKNOWN | 112 MHz conditional on supported IF mode; other limits UNKNOWN | E-band/SDB UNKNOWN; board and release dependent | Conditional, exact variant required |
| Huawei XMC-5D | UNKNOWN | Catalog notes family maximum 4096QAM for applicable configuration; XPIC UNKNOWN | E-band/SDB UNKNOWN; board, mode and license dependent | Conditional, verify exact configuration |
| Huawei XMC-5D Pro | UNKNOWN | Catalog documents CA example at 23 GHz only; cannot transfer it to OTA bands; XPIC UNKNOWN | SDB UNKNOWN; software/license/channel support required for CA | Conditional |
| Huawei ISV 3 | N/A board | Modes listed as IS3/IS2; XPIC license/config dependent | E-band/SDB UNKNOWN | Conditional |
| Huawei ISM 6 | N/A board | Modes listed as IS3/IS6/IS2; other capability matrix UNKNOWN | E-band/SDB UNKNOWN | Conditional |
| Huawei ISM 8 | N/A board | Catalog lists mode ceilings; not a connected-ODU guarantee; XPIC UNKNOWN | E-band/SDB UNKNOWN | Conditional |
| Huawei ISM 10 | UNKNOWN | UNKNOWN | E-band/SDB UNKNOWN | REQUIRES_VERIFICATION |
| Huawei MXUF4 | N/A | Project catalog identifies an RTN 380 R2 system-board role; RF capabilities UNKNOWN | SDB support UNKNOWN | Conditional role only |
| Huawei MXXI4B | UNKNOWN | Product role and specifications UNKNOWN | SDB UNKNOWN | REQUIRES_VERIFICATION |
| Huawei MXXI5E | UNKNOWN | Product role and specifications UNKNOWN | SDB UNKNOWN | REQUIRES_VERIFICATION |
| Huawei MXUG4 | UNKNOWN | Product role and specifications UNKNOWN | SDB UNKNOWN | REQUIRES_VERIFICATION |
| Nokia MPT-HC | UNKNOWN | Generation-specific modulation/CS/XPIC UNKNOWN | E-band/SDB UNKNOWN | REQUIRES_VERIFICATION |
| Nokia MPT-HLS | UNKNOWN | Indoor long-haul system; exact transceiver/platform unknown | E-band/SDB UNKNOWN | REQUIRES_VERIFICATION |
| Nokia MPT-HQAM | UNKNOWN | Catalog has conditional family modulation/XPIC statements; exact band, CS and endpoint mode required | SDB UNKNOWN | Conditional |
| Nokia MPT-MC | UNKNOWN | Modulation/CS/XPIC UNKNOWN; PFoE/cabling constraints need checking | E-band/SDB UNKNOWN | REQUIRES_VERIFICATION |
| Nokia UBT-m | E-band family only; exact tuning/CS UNKNOWN | Adaptive modulation noted; maximum UNKNOWN; single carrier | E-band channel must match exact variant; Huawei SDB interoperability UNKNOWN | Conditional |
| Nokia UBT-T | Family range stated as 5.8–42 GHz; exact tuning/CS UNKNOWN | Carrier mode and XPIC are variant/config dependent | Not E-band; SDB UNKNOWN | REQUIRES_VERIFICATION |

Source traceability available in the project is limited to notes embedded in the equipment records, without document version/model revision citations. For a verified design, add those source citations and exact versions to the inventory; do not infer them from this table.

## SDB architecture and status

Huawei describes SDB as combining conventional microwave and E-band using link aggregation, adaptive modulation and QoS. Huawei product examples also describe master/slave roles for specific RTN combinations. These are product-family-specific facts and do not establish compatibility for the XMC and MX* inventory identifiers in this project.

Sources:

- [Huawei Super Dual Band solution](https://carrier.huawei.com/en/technical-topics/wireless-network/microwave/super-dual-band)
- [Huawei RTN 380AX product page](https://carrier.huawei.com/kr/products/wireless-network/microwave/e-band/rtn380ax)
- [Huawei RTN 380 product page](https://carrier.huawei.com/en/products/wireless-network/microwave/e-band/rtn380)
- [Huawei MTN SDB deployment release](https://www.huawei.com/en/news/2024/10/mtn-sdb-ibt)

The application currently implements a conditional candidate check, not an equipment-verified SDB design. Huawei is the only vendor accepted by the evaluator; Nokia returns unsupported because no interoperability is established. The SDB panel reports both endpoint selections, common and E-band member channels, OTA raster and operator allocation attestation, master endpoint, aggregation/QoS status, and antenna proposal. If a planner enters member capacities and marks them verified, the evaluator reports the member sum; it reports usable aggregate only when the system limit, platform, aggregation and QoS are also marked verified. It compares common-band member capacity against the protected traffic target and marks E-band unavailable service capacity unknown until platform and scheduling are verified. These flags are planner attestations, not automatically sourced evidence, and the overall status stays conditional because model-specific common-band/equipment/antenna facts remain unknown.

Not implemented/verified yet: exact RTN/EM6D hardware combinations and software release restrictions; hardware-validated master/slave roles; automatic member link-budget capacity; vendor-defined scheduling and degradation behavior; E-band endpoint component role matching; antenna model combinations; separate antenna mounting/clearance/cable/power/surge checks; protection behavior; and member-specific Pathloss handover. Hardware and Software Upgrade now display an SDB candidate/rejection advisory, but do not generate an SDB migration design or validate its member hardware/software.

## Capacity and Pathloss

The existing capacity function is explicitly an estimate: channel spacing × a modulation spectral-efficiency lookup × a fixed 0.6 efficiency assumption, with a 0.75 planning headroom. It is neither a manufacturer throughput table nor measured traffic demand. `1+1` is treated as one usable carrier; XPIC, 2+0, 4+0 and CA have separate configuration handling and conditional compatibility notes. Do not use that estimated result as SDB verified member capacity.

For conventional and E-band member links, Pathloss still needs site coordinates/elevations, path profile/obstructions, antenna model/gain/height/polarization, cable and connector losses, transmit power, receiver sensitivity by modulation/channel width, interference, rain/climate data and availability target. SDB requires those checks independently for both members plus verified aggregation/scheduler behavior and service behavior when E-band degrades or fails. The common-band-only member capacity must meet the protected traffic target if that is the design requirement.

No numerical engineering example is asserted here because the required model-specific throughput and link-budget inputs are absent.

## Test report

For this update, `python -m pytest -q` reports 47 passed and 2 skipped; `git diff --check` passes. The skips are existing environment-dependent cases, and pytest emitted third-party `openpyxl` UTC deprecation warnings. The local Node.js CLI is unavailable, so `node --test test_backhaul_engine.cjs` and Node syntax checks could not be run.

A local browser smoke test loaded the updated overview and Backhaul Studio without page errors. It verified that a 0.8 km Huawei design prefills 38 GHz and its mapped radio, a manual 18 GHz selection remains unchanged when distance changes, and restoring the automatic profile at 3 km chooses 26 GHz with the 0.6 m reference antenna. The browser-loaded loss helper returned 0.90 dB for the 7 GHz / 1.2 m table row, connector-only 0.50 dB for XMC-5D Pro and E-band, and an incomplete result for a missing exact table combination. Full RSL and upgrade interaction flows are not covered by an automated browser test.

## Remaining limitations

- The implementation does not yet meet full SDB acceptance: no verified SDB equipment matrix, member budget/capacity, scheduling, E-band availability allocation, physical installation validation, or upgrade workflow integration.
- E-band raster availability in `Frequencies_OTA.csv` is not a site/channel grant; operator coordination remains required.
- Exact hardware/software/license compatibility and manufacturer throughput data remain absent for most listed models.
- No automated browser test runner is installed, and the existing GNE regression fixture files are absent from this checkout.
- Pathloss remains the final RF validation environment.
