# Lean Proofs

Look up a Solana program and see what has been checked about it. Start with the [program directory](https://proofs.leanclient.app) or open the [AMM v2 evidence](https://proofs.leanclient.app/amm-v2) for a worked example.

## Read a program entry

1. **Check the address and network.** Look for an upgrade authority. If the program can change, a previous result may describe an older build.
2. **Match the build.** Compare the executable on chain with the version named by the evidence. Matching bytes establish which build was deployed.
3. **Read the statement.** Identify the exact property, the assumptions and whether the proof covers Lean source or compiled instructions. A result for one operation leaves other operations and market prices outside its scope.

## Pick a next step

| Goal | Start here |
| --- | --- |
| Reproduce an AMM result | [Instructions, hashes and downloadable evidence for v2](https://proofs.leanclient.app/amm-v2) |
| Review a presale | [Launch contracts and replay instructions](https://github.com/Lean-Client/lean-launch) |
| Build your own program | [Lean Solana Kit walkthrough](https://github.com/Lean-Client/lean-solana-kit/blob/main/docs/getting-started.md) |
| Compare a build with mainnet | [Lean Verify](https://leanclient.app/verify) |
| Browse practice problems | [Bounty archive](https://proofs.leanclient.app/bounties) and [agent guide](https://proofs.leanclient.app/agents) |

**Bounty status.** Public submissions through the website and MCP are paused. Practice statements and historical devnet activity do not represent funded mainnet rewards.

## How verification works

A sponsor fixes a target. The builder exports a proof, and a separate check compares the theorem to the target. Two kernels check the exported declarations. The on-chain market relies on a checker signature. See the [design and assumptions](DESIGN.md) for what the signature means.

## Repository guide

| Directory | Contents |
| --- | --- |
| [Market](Market) and [Treasury](Treasury) | On-chain market and treasury programs in Lean |
| [checker](checker) | Builder, signer, isolation configuration and verification tests |
| [server](server) | Directory API, program indexing and job queue |
| [web](web) | Browser interface and route tests |
| [farm](farm) | [Reference staking program](farm/README.md) and [proof standard](farm/standard/README.md) |
| [scripts](scripts) and [deploy](deploy) | Development tools and historical devnet settings |

The deployed browser uses a separate release branch. The reference farm remains available as source. The former Farms browsing page has been retired.

## Proving a standard slot without anyone running your code

*Built on branch `export-proofs`, not deployed yet: [DESIGN.md §3.12](DESIGN.md).* For a slot of the Farm Safety
Standard stated of a program's **bytes on chain**, you build the proof on your own machine and upload its *export*
(the kernel terms, as a file). The checker reads the file as data, with a binding program and two kernels; it
builds nothing of yours, so this path needs no invitation. Statements about a Lean source, and every custom
statement, still go through the source path above and its allow-list.

You need Node 18+, the official Lean 4.36.0 release (it ships `leanexport`, `leanchecker` and `nanoda_bin`) and a
Lake project that requires lean-solana-kit at the pinned version (`rev = "v0.2.0"`), with a library named `Bounty`.

```
# 1. the pinned standard and the decoding of the program's code, into your project (Bounty/…, Bounty/Built.lean)
node scripts/lf-prove.mjs init MyProject --standard farm-safety-v1.4 --program <address> --cluster devnet

# 2. write your adapter and your proof. The theorem must be named Solution.target, with no universe parameters:
#      def Bounty.Target : Prop := FarmSafety.P3 (FarmSafety.ofBuild Spec.Built.prog) My.adapter
#      theorem Solution.target : Bounty.Target := …
#    (or state the slot directly as the theorem's type). The proof may import and use anything of yours.

# 3. build, export, compress; the manifest beside the upload names its sha256, the slot and the adapter's hash
node scripts/lf-prove.mjs export MyProject My.Module --standard farm-safety-v1.4 --out upload.ndjson.gz

# 4. run exactly what the checker will run (the binding program, Lean's kernel, nanoda; its limits)
node scripts/lf-prove.mjs verify upload.ndjson.gz --project MyProject --standard farm-safety-v1.4
#    add --docker to run it inside the checker's own sandbox (needs Docker and the environment image). The checker's
#    second kernel is nanoda 0.4.33; the Lean release ships 0.4.17, and verify says which one it ran (NANODA=<path>
#    names a newer build of github.com/ammkrn/nanoda_lib)

# 5. commit and upload, as for any bounty: the commitment is over the upload's bytes
node scripts/lf-prove.mjs commitment upload.ndjson.gz <bounty> <payee>     # what Submit carries
curl -X POST -H 'Content-Type: application/gzip' --data-binary @upload.ndjson.gz \
  https://lpm-api-production.up.railway.app/api/submissions/<bounty>/<index>/archive
```

What to know before you upload:

* An upload is at most 48 MB compressed and 256 MB unpacked (the farm's proofs are 84 to 101 MB unpacked, 14 MB
  compressed), and must check within 900 CPU seconds and 6 GB per kernel. Out of time or memory is a refusal, not
  a retry: `verify` applies the same limits.
* A refused export makes your wallet wait before its next one is taken (ten minutes, doubling). Run `verify` first.
* The first time, the tool makes the standard's *trusted table* from your own environment (about two minutes) and
  stops unless its hash is the one pinned in `checker/standards.json`. If it stops, your project is not built with
  the pinned Lean and kit, or its copy of the standard was changed.
* The program must be one the model describes: sBPF version 3, loaded by the chain's strict loader exactly as the
  checker decodes it, calling only system calls the kit's model knows. `init` and `statement` refuse any other.
* Everything the *statement* depends on must be the pinned definitions: the slot, `ofBuild`, the decoding of the
  bytes, Lean's core and the kit under their own names. Only your adapter (any closed term of the adapter's type)
  and your proof are yours. The adapter may not read an `opaque` constant or a `partial` function; the only axioms
  anywhere in the file are `propext`, `Classical.choice` and `Quot.sound`.
* The record shows your adapter's hash and a rendering of it from the kernel's terms. A sponsor may have fixed the
  adapter by hash: `node scripts/lf-prove.mjs adapter MyProject My.Module My.adapter --standard …` prints yours.
* To sponsor such a bounty: `node scripts/lf-prove.mjs statement --standard farm-safety-v1.4 --slot P3 --program
  <address> --cluster devnet [--adapter <hash>] --api <backend>` makes the statement (eleven fields, no package)
  and prints the four values a `Post` carries; the app's "New bounty" form does the same.

No slot of the standard is proven of a build yet (the reference farm's seven are proven of its Lean source), so
today this path is exercised by the tests, with a stand-in standard whose slot is provable of a small build.


## Historical deployment records

<details>
<summary>Network identifiers and reference program addresses</summary>

These identifiers describe earlier deployments. They do not indicate that a service is accepting jobs or that a reward is available.

| Record | Value |
| --- | --- |
| API | https://lpm-api-production.up.railway.app (`/api/programs`, `/api/config`, `/api/bounties`, `/api/verdicts`, `/health`) |
| Cluster | Solana devnet; programs, configs, the test $LEAN mint and the pool are in [devnet.json](devnet.json) |
| Checker key | `EASWoU2JNbjh8PBjzU98WkBfaisLCoiXD6JCxAiykk7w` |

</details>

## Development checks

The web and fixture checks below are for contributors. Run the checker tests only in a dedicated, isolated development environment. They may build and evaluate test submissions.


```
make test                      # the programs in LiteSVM (Rust)
node tests/market-js.mjs web/src/market-fixtures.json
node web/test/farm.mjs         # the farm page's arithmetic and instructions against a LiteSVM run of the build (make farm-fixtures)
node server/test/run.mjs       # the backend on a fixture chain: the allow-list, the directory (facts, tiers, stale proofs)
node server/test/farms.mjs     # the reference farm on two clusters: the relay's rule, mainnet through the relay, lists and positions
node checker/test/api.mjs      # the checker's two processes against a mock backend: the allow-list, standard statements and their level, the data-only path
node checker/test/bind.mjs     # the binding program on real and crafted exports: every attack of DESIGN.md §3.12 refused (no Docker, no Lean)
node checker/test/elf.mjs      # the strict decoder of a program's bytes against Agave's own loader (solana-sbpf), on real and mutated files
node checker/test/data.mjs     # the data-only path through the sandbox, both kernels and the signer (--farm DIR: the farm's seven exports)
node checker/test/attacks.mjs   # attack files through the binding program and both kernels in the sandbox: which layer refuses each (--real: the checker's own limits)
node web/test/data.mjs         # the app's forms for a standard slot and an export upload, in a headless browser
node server/test/data.mjs      # the backend's side of it: descriptors, export uploads, bounds, the directory
checker/test/isolation.sh      # what the sandbox blocks
node checker/test/corpus.mjs   # every honest and malicious case through the real pipeline
scripts/e2e.sh local           # everything together on a local validator
```
