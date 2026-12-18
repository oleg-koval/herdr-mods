# herdr.json v1

A proposed pack manifest for Herdr Desktop. Put one `herdr.json` at the root of a distributable pack. The manager can read it to establish what the pack provides, what it needs and where to check for releases. The format is a proposal for the Mods and Layouts manager.

| File or preference | What it records |
| --- | --- |
| `herdr.json` | Pack identity, upstream source, bundled mods and layouts, and dependencies |
| Native `mod.json` and layout files | Herdr's runtime behavior, including overlays, commands, and layout composition |
| A provider's installed record or `herdr.lock.json` | The provider that owns the install, exact installed revision, and resolved dependencies |
| **Required** checklist | Which installed items the person wants to monitor on this computer |

[JSON Schema](../schemas/herdr.schema.json) · [Fielddesk Tools example](../fielddesk-tools/herdr.json)

## Manifest fields

- **schemaVersion** selects the manifest format. A reader must reject unsupported versions before offering install or update. Readers ignore root `x-*` extensions they do not recognize.
- **id** is a stable, lowercase `publisher/pack` identifier. **name** is its display name. **version** is optional and uses stable `MAJOR.MINOR.PATCH`. Unversioned packs can track Git and be locked to a commit.
- **source** gives the canonical HTTPS Git URL, a full branch or tag ref, and an optional pack path relative to the repository root. Omit the path for a pack at the root. The installer's trusted catalog or the user's explicit source selection establishes which upstream to use. A downloaded manifest cannot redirect updates to another repository.
- **provides** lists the native IDs delivered together. A mod ID maps to `mods/<id>/`. A layout ID maps to `layouts/<id>.json` and may have assets alongside it. Every declared mod and layout must exist in the source.
- **requires.herdr** gives an inclusive `minimum` and/or exclusive `before` app version. **requires.packs** uses the same bounds per pack ID. An empty constraint requires that pack at any version or pinned revision. A bounded dependency requires a declared version. **requires.executables** describes command prerequisites. A manager can report a missing executable. The manifest grants no authority to install it or run a setup command.

The v1 schema covers document structure. The resolver must also verify a valid Git ref, safe paths inside the pack, file existence, nonempty version intervals, an acyclic dependency graph, and exclusive ownership of each native mod or layout ID. A path or symlink that escapes the pack fails validation.

## Check, apply, and disable

1. **Check updates** asks the provider for a candidate revision, compares it with the installed revision, and reports what it knows. An upstream or provider error leaves availability unknown. For a local checkout, report the inspected revision. An independent Git installer can fetch the authorized ref into its own cache to check upstream.
2. **Update** uses the exact candidate revision the person selected. Resolve and verify the full pack and its dependencies before applying any files. Capture the old revision so the installer can recover if applying the pack fails.
3. **Disable** checks reverse dependencies and active layouts first. Show the blocking pack or layout when it cannot proceed.

Installers register the authored manifest at `packs/<publisher>/<pack>/herdr.json` in the Herdr app directory. A manager can read these registered manifests for membership and dependencies, alongside the metadata available for older packs.

Managed packs keep their existing provider as owner. For Fielddesk, the dotfiles submodule pin determines the installed revision. Marketplace can project its existing `marketplace.json` dependencies and installed records into this model. Legacy packs remain visible with the metadata the manager can discover.

For a new standalone provider that needs its own lock, use a generated `herdr.lock.json` with `schemaVersion: 1` and a `packs` object keyed by manifest ID. Each entry records `provider`, the canonical `source`, the exact Git `revision`, and the resolved dependency IDs and revisions. The lock represents the last successful install. Advance it only after the installed files have been verified.

The Fielddesk example lists the shipped mod folders in the Fielddesk Tools pack. Its layouts live in the separate Herdr Layouts repository. The example declares Node.js for the manager, and a per-pack release version remains optional.
