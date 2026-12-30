# 0001 — Deploy to k3s on Linode with Argo CD, Vault and Helm

- **Status:** Accepted, stages 0–9 implemented; stage 10 done in the repo
- **Date:** 2026-09-25, revised 2026-09-26 (compute, storage, budget and probes)
- **Replaces:** Vercel git-integration deploys and Vercel Cron
- **Amended by:** [ADR 0002](0002-run-k3s-at-home-behind-a-cloudflare-tunnel.md): the cluster moved
  from Linode to home on 2026-11-02. The Linode details below are history.
- **Amended by:** [ADR 0004](0004-keep-cluster-secrets-in-git-with-sops.md): cluster secrets move
  from Vault to SOPS-encrypted files in git, and Vault is retired.

## Context

Production today is Vercel's git integration (`vercel.json`) against Neon Postgres. Migrations
run only inside a Vercel production build (`scripts/build.ts:94-133`). The nightly sweep is a
Vercel Cron calling `/api/cron/nightly-sweep` with `CRON_SECRET`. There is no container registry,
and CI (`.github/workflows/ci.yml`) runs on pull requests only.

The goal of the move is **portfolio and learning**: to run the app the way a GitOps shop would,
on Kubernetes, with Vault holding secrets and Helm packaging everything. Some operational toil is
accepted as the price of that. Reliable hosting alone would not justify this stack.

### Budget

Issue #1's constraint 7 caps the project at **about £5 a month**. No Kubernetes design with
Argo CD and Vault fits that on Linode. The only plan under £5 is the 1 GB Nanode, and k3s plus
the app alone take most of it. **This decision raises the ceiling to about $25 a month
(roughly £19)**, knowingly, as the cost of the portfolio goal. Constraint 7 in issue #1 has to
be revised to match.

The first draft of this ADR picked LKE on an 8 GB node, which came to about $64 a month. It was
revised before any infrastructure existed.

| Item | Monthly |
|---|---|
| Linode 4 GB shared VM | $24.00 |
| Block Storage, 10 GB (Vault) | $1.00 |
| Cloudflare R2 (Terraform state, Vault snapshots), under the 10 GB free tier | $0 |
| **Total** | **≈ $25** |

Prices are from Akamai's North America pricing page, read 2026-09-26.

## Decision

### Infrastructure — Terraform

- **Compute.** **k3s on one Linode 4 GB VM.** Terraform creates the VM and cloud-init installs
  k3s. There is no NodeBalancer: k3s's built-in ServiceLB binds 80 and 443 on the VM's own
  public IP. k3s's bundled Traefik is disabled (`--disable traefik`), so Argo CD installs and
  owns Traefik like everything else.
- **Secrets at rest.** k3s is installed with `--secrets-encryption`. Without it, k3s keeps every
  Kubernetes Secret, including each one External Secrets copies out of Vault, unencrypted in
  its datastore on the VM's disk.
- **One VM, knowingly.** A VM failure or reboot is a full outage, and Vault comes back sealed.
  k3s upgrades are ours to run; nothing replaces the node for us.
- **Terraform state.** Kept in a private Cloudflare R2 bucket through the S3 backend, with
  `use_lockfile` locking. That bucket is **created by hand**: Terraform can't create the bucket
  its own state lives in. R2 has no bucket versioning, so state backups are taken by hand
  (`infra/terraform/README.md`). The kubeconfig is **not** in state: `fetch-kubeconfig` copies
  it over SSH to the laptop, so the state never holds cluster-admin credentials.
- **Where the code lives.** `infra/terraform/` in this repo, run through `./tf`, which loads
  the Linode, Cloudflare and R2 tokens from Bitwarden into that one process's environment.
- **Region and access.** `us-iad` (Washington DC), next to Neon's `aws-us-east-1`, on Ubuntu
  24.04. A Linode Cloud Firewall allows 80/443 from anywhere and SSH/6443 only from the
  laptop's current IP. Unattended security upgrades are on; automatic reboots are off, because
  a reboot seals Vault.
- **Rebuilds.** Changing cloud-init, the image or the SSH key replaces the VM. That is
  intended: the cluster is rebuilt from git, and Vault's volume is reattached and mounted
  without formatting (`lifecycle { prevent_destroy = true }` guards it).
- **DNS.** Cloudflare A records for the root, `staging.` and `argocd.` hosts, pointing at the
  VM's public IP. Cloudflare proxy is off so cert-manager's HTTP-01 challenge works.
- **Vault's disk.** A 10 GB Linode Block Storage volume, attached by Terraform, mounted on the
  host and given to Vault as a local PersistentVolume. It survives the VM being rebuilt.
- **Argo CD bootstrap.** A script, `bootstrap/install` in the gitops repo, installs Argo CD
  once per cluster: it renders the chart version and values that `apps/argocd.yaml` names,
  adds the repository credential from Bitwarden, and applies a single root Application. From
  then on Argo manages everything, including its own chart, through app-of-apps. *Revised
  2026-10-01:* the first draft had Terraform install it, but the VM is rebuilt from scratch
  whenever cloud-init changes, and Terraform state describing in-cluster objects would then
  describe a cluster that no longer exists. The script keeps no state.
- **Vault configuration.** A second Terraform root, run over `kubectl port-forward`, manages the
  KV v2 mount, the Kubernetes auth roles, per-environment policies and Google OIDC login. It never
  manages secret values. Its first apply runs with the root token, and creates the admin policy
  and the Google login. After that it runs with the token from `vault login -method=oidc`, and
  the root token is revoked. The admin OIDC client secret goes through the provider's write-only
  `oidc_client_secret_wo` from an ephemeral variable, so it reaches Vault but never the state
  or a plan file (Terraform 1.11+). Rotating it means bumping `oidc_client_secret_wo_version`.

### GitOps

- **Repository.** A separate private repo, `Joyaroin/mediasafe-gitops`, holds:
  - `apps/`: one plain `Application` file per thing that runs (no ApplicationSet);
  - `platform/<name>/`: values for the platform charts — Argo CD, then Vault, External
    Secrets Operator, cert-manager, Traefik and Valkey;
  - `charts/mediasafe`, with `values-staging.yaml` and `values-prod.yaml`;
  - `bootstrap/`: the install script and the root Application.
- **Argo CD's footprint.** Dex, notifications and the ApplicationSet controller are off: sign-in
  is native Google OIDC, nothing sends notifications, and plain Applications need no
  ApplicationSet controller.
- **Sync policy.** Every Application is automated, with prune and selfHeal. Git is the only way
  to change the cluster.
- **Argo CD UI.** Public at `argocd.<domain>`, signed in with Google OIDC (native, no Dex) and
  restricted to Adham's email. It uses its own Google OAuth client, separate from the app's
  sign-in client. It goes public only **after Vault exists** (stage 5), because its OIDC client
  secret comes from Vault through External Secrets. Until then it's reached by port-forward.
- **Argo CD's access to the gitops repo.** A read-only deploy key on `mediasafe-gitops`, added
  as Argo CD's repository credential at bootstrap. CI writes to that repo with a separate
  fine-grained PAT (see Delivery).

### Delivery

1. **PR CI** (`ci.yml`) stays as the pull-request gate. It also runs the cache-handler test
   against a Valkey service container (see Runtime).
2. **Build.** A push to `main` builds the image and pushes it to
   `ghcr.io/joyaroin/mediasafe:<sha>`. The package is private.
   - Sentry source maps are uploaded in the same build, using `SENTRY_AUTH_TOKEN` passed as a
     BuildKit secret.
   - `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG` and `SENTRY_PROJECT` are build arguments. The DSN
     is baked into the browser bundle, which is why build-time values come from Actions
     secrets rather than Vault.
3. **Staging deploy.** CI then commits the new tag into `values-staging.yaml`, authenticating
   with a fine-grained PAT. The PAT must be rotated by hand before it expires; when it lapses the
   push fails and the workflow goes red.
4. **Prod promotion.** A manual `workflow_dispatch` copies the staging tag into
   `values-prod.yaml`.
5. **Migrations.** An Argo CD `PreSync` hook Job runs `node dist/migrate.mjs` from the same
   image before the Deployment rolls. The runner is `db/migrate.ts` bundled with esbuild; the
   container build itself never migrates, because `VERCEL` is unset. This relies on the
   existing expand-contract, forward-only migration rule.

### Runtime

One image serves both environments. `SENTRY_ENVIRONMENT` is set per namespace, and the Sentry
server SDK reads it with no code change. The browser SDK can't: its config is baked in at build
time, so staging's browser errors are tagged the same as prod's.

| | Staging | Prod |
|---|---|---|
| Namespace | `mediasafe-staging` | `mediasafe-prod` |
| Replicas | 1 | 2 |
| Database | Neon branch seeded from `fixtures/mediasafe-seed.json` (no real user data) | Neon, pooled URL, unchanged |
| Valkey | Own pod, no volume | Own pod, no volume |
| Vault path | `kv/mediasafe/staging/*` | `kv/mediasafe/prod/*` |
| Nightly sweep | 07:00 UTC | 09:00 UTC |
| Hostname | `staging.<domain>` | `<domain>` |

- **Shared cache** (`cache-handler.mjs`, implemented).
  - *Why it's needed.* The app caches reads with `unstable_cache` and clears them with
    `revalidateTag`/`updateTag` (`cache/tags.ts`, `cache/borrowed-facts.ts`). Self-hosted, each
    pod keeps its own cache, so an invalidation reaches only the pod that received it.
  - *What it does.* Entries and per-tag clear marks live in Valkey, which orders lookups and
    clears by a revision number. A fill whose read began before a clear of one of its tags is
    neither stored nor served. `get` itself checks an entry against its tags' marks, because
    Next's built-in check reads an in-process map that only the file-system handler writes.
  - *A stale-while-revalidate clear is a miss.* `revalidateTag(tag, "max")` is answered with a
    miss, not by serving the old entry once. The library reads have no `revalidate` window, so
    an old entry handed back would be served forever. Readers get fresher data than on Vercel,
    at the cost of one blocking read after each write.
  - *When Valkey is down.* Reads are a miss; failures go to Sentry, at most once a minute per
    operation. Entries expire from Valkey after a day, which caps how long a lost invalidation
    can last.
  - *When it's switched on.* In every build (`next.config.ts`). With no `VALKEY_URL` at run time,
    nothing is cached.
- **Cache-handler test.** Staging runs one replica, so it can't show cross-pod invalidation.
  CI tests it instead: two handler instances share one real Valkey, one revalidates a tag, and
  the other must then treat the entry as gone.
- **Nightly sweep.** A CronJob curls the in-cluster Service at `/api/cron/nightly-sweep` with
  `Bearer CRON_SECRET`. It must stay HTTP, because the route's cache busting only works inside
  the Next.js runtime (see `route.ts`).
- **Probes.** Liveness and readiness probes hit **`/sign-in`**, which is already exempt from
  `proxy.ts`. There is no new route: constraint 5 forbids adding unauthenticated routes. Without
  a session cookie, `/sign-in` renders 200 even with the database unreachable (checked
  2026-09-26), so a Neon blip doesn't restart healthy pods. If a database call is ever added to
  that page before the session check, the probes start depending on Neon.
- **Secrets.** External Secrets Operator syncs Vault into ordinary Kubernetes Secrets, so the app
  still reads `process.env`. Each namespace has its own `SecretStore` and Vault role, so staging
  cannot read prod's secrets. The GHCR pull secret is a `read:packages` token in Vault, rendered
  by ESO as a `dockerconfigjson` Secret.
- **Ingress.** Traefik (chart 41.6.1, v3.7.13) implements Gateway API v1.6.1, the version it is
  built against. One Gateway, `gateway/public`, has a plain-HTTP listener and one HTTPS listener
  per hostname. cert-manager (v1.21.2) issues each listener's Let's Encrypt certificate from
  the Gateway's `cert-manager.io/cluster-issuer` annotation, answering HTTP-01 through the
  plain-HTTP listener. Everything else on HTTP gets a 301 to HTTPS; the challenge routes win
  because an Exact path match outranks the redirect's prefix. No ACME contact email.
  - Traefik's Service uses `externalTrafficPolicy: Local`, so the app sees the visitor's real
    IP, which Better Auth's rate limiting keys on.
  - Traefik's chart CRDs are skipped (`skipCrds`): its 25 Hub and IngressRoute CRDs were unused
    and cost about 475 MiB of API-server memory.
- **NetworkPolicies.** Default-deny in each namespace, enforced by k3s's built-in network-policy
  controller, with explicit allows:
  - gateway → app;
  - app → Valkey;
  - ESO → Vault;
  - egress to Neon, TMDB, Google and Sentry.

### Vault

- **Deployment.** In-cluster, from the official Helm chart, with integrated Raft storage on the
  Block Storage volume. The API and UI are reachable **only by `kubectl port-forward`**; the UI
  shares a listener with the whole API, so it is never routed publicly.
- **Unseal and root token.** Initialised with `-key-shares=1 -key-threshold=1`, and the unseal
  key is kept in the password manager. Linode has no KMS, so there's no auto-unseal: every pod
  restart needs a manual unseal. The root token is revoked after bootstrap, but only once the
  Google admin login has been shown to work. If that login breaks later,
  `vault operator generate-root` makes a new root token from the unseal key.
- **Secret values.** Entered by hand with `vault kv put`, never through Terraform (they would
  land in state in plaintext) and never through git.
- **Backup.** A nightly `vault operator raft snapshot save` CronJob writes to Cloudflare R2. The
  restore is tested once and written down before stage 6.

### Cutover

1. Stand up staging completely and verify sign-in, the sweep and a deploy.
2. Deploy prod on the new domain with its CronJob **suspended**. Freeze merges to `main` from
   here until step 5, because Vercel and the PreSync Job would both migrate the same Neon
   database.
3. Add the new origin to the Google OAuth redirect URIs, and set `BETTER_AUTH_URL`.
4. Turn off Vercel's git deploys and its cron, so there's no second migrator and no double
   sweep.
5. Unsuspend the prod CronJob and lift the merge freeze.
6. Delete the Vercel project, `vercel.json`, and the `VERCEL`/`VERCEL_ENV` branches in
   `scripts/build.ts` and `next.config.ts`. Update the README ("single deploy target") and
   `CLAUDE.md`'s stack line.

## Consequences

- **The monthly bill rises** from $0 to about $25.
- **Preview deploys are gone.** Per-PR Vercel previews are replaced by one long-lived staging
  environment.
- **Deploys and upgrades cause downtime.** On one VM, rollouts are only as safe as two replicas
  on one host allow, and k3s upgrades and reboots are outages.
- **Recurring manual tasks.** Vault needs a manual unseal after every pod restart and every
  reboot. The CI PAT needs rotating before it expires.
- **Monitoring is deferred.** v1 relies on Sentry plus `kubectl`.

## Alternatives rejected

- **Compute.**
  - LKE on 1 × 8 GB (the first draft): about $64 a month with the NodeBalancer and Object
    Storage.
  - LKE on 1 × 4 GB: about $34 a month. It still needs the $10 NodeBalancer, LKE's system pods
    take part of the 4 GB, and whether a 1-node pool is allowed wasn't verified.
  - k3s on a 2 GB VM ($12): fits only with Flux, no staging and one prod replica, which also
    makes the shared cache pointless.
  - Oracle Cloud Always Free ARM: the only £0 option, but not Linode, it needs multi-arch
    images, and idle instances get reclaimed.
  - kubeadm: too much upkeep for one app.
- **Object storage.** Linode Object Storage: a $5 monthly minimum for data that fits R2's free
  tier.
- **GitOps controllers.**
  - Flux: Argo CD's UI and its place in job postings suit the portfolio goal better.
- **Vault hosting.**
  - A separate VM: sits outside GitOps.
  - HCP Vault Dedicated: costs more than the rest of the stack.
- **Databases.**
  - CloudNativePG or Linode Managed Postgres: either would need wsproxy in prod or a second DB
    driver, which breaks the README's "one data path" rule.
- **How secrets reach the pod.**
  - Vault Agent Injector: file-based secrets need a wrapper to become `process.env`.
  - Vault Secrets Operator: works only with Vault, so the skill transfers less.
- **Migration runners.**
  - Init containers: race each other once there's more than one replica.
  - A CI step: would put the prod DB credential in GitHub.
- **Cron.** Running the sweep as a script would skip its Next.js cache busting.
- **Probes.** A new `/api/healthz` route: it would be the first truly unauthenticated route,
  against constraint 5.
- **Ingress controllers.** ingress-nginx: upstream announced its retirement in late 2025.

## Unverified at time of writing

- ~~Whether Neon's project is in `aws-us-east-1`.~~ Checked 2026-10-10: it is in **`aws-us-east-2`**
  (Ohio). Kept: Vercel's default function region is `iad1` (D.C.), so production already crosses
  D.C.–Ohio (about 10–15 ms per round trip), and moving either side costs a migration.
- ingress-nginx's current retirement status (it is not used either way).

## Rollout

0. **Get the app ready for containers.** ✅ Done on `infra-migration`: the production image,
   the bundled migrator, the Valkey cache handler and its CI test, and the env docs.
1. **Build and push the image.** ✅ Written on `infra-migration` as
   `.github/workflows/image.yml`: on every push to `main` it pushes
   `ghcr.io/joyaroin/mediasafe:<sha>` (amd64, no attestations) and keeps the newest ten
   versions. It first runs when the branch merges, so pulling from GHCR is not yet verified.
2. **Infrastructure.** ✅ Applied 2026-10-01 from `infra/terraform/`: VM `mediasafe-node`
   at 139.144.213.62, the 10 GB Vault volume mounted at `/mnt/vault-data`, k3s
   `v1.36.4+k3s1` Ready with secrets encryption on and no bundled Traefik, and the three
   Cloudflare records resolving. Verified: R2 state locking blocks a concurrent plan, and
   `kubectl` reaches the API over the public IP without a `tls-san` change.
3. **GitOps bootstrap.** ✅ Done 2026-10-01. Argo CD v3.5.3 is installed by
   `bootstrap/install` and manages itself through `apps/argocd.yaml`. Verified with a smoke
   app: a commit reached the cluster in under 4 minutes (Argo's polling interval; there is no
   webhook), a hand edit was reverted in 2 seconds, and deleting the app from git removed it
   and its namespace. A namespace is only removed if it is tracked as a manifest: Argo never
   deletes one it merely auto-created with `CreateNamespace=true`.
4. **Ingress and TLS.** ✅ Done 2026-10-02. Verified from outside: HTTP→HTTPS 301 keeping the
   path, browser-trusted production certificates for all three hostnames, and the client's
   real IP reaching the backend. Notes from doing it:
   - Argo CD's sync waves only order *creation* unless Applications get a health check;
     `platform/argocd/values.yaml` adds the one from Argo's docs, so a wave now waits for the
     last to be Healthy.
   - Certificates were issued from Let's Encrypt staging first, then switched to production.
   - With `skipCrds`, Argo stopped rendering Traefik's CRDs but did not prune them: they had no
     tracking annotation. They were deleted by hand once, after checking none held objects.
   - After that cleanup and a `k3s` restart, `k3s-server` dropped from 1.33 GB to 851 MiB; the
     node has about 2.2 GB available.
5. **Vault and ESO.** ✅ Done 2026-10-10.
   - Vault 2.1.1 (Raft, on the volume), configured by `infra/vault/`. Vault 2.0 made
     `sys/generate-root` authenticated; it is re-enabled unauthenticated, because the recovery
     path above needs it.
   - External Secrets 2.11.0 without cluster-scoped kinds. Verified: staging reading prod's path
     gets 403 from Vault.
   - Nightly snapshot CronJob to R2 bucket `mediasafe-vault-snapshots` (Terraform, 14-day
     expiry). The restore is `bootstrap/vault-restore-drill` in the gitops repo, and it passed:
     the newest snapshot restored into a throwaway Vault, the original unseal key opened it,
     `generate-root` minted a token from that key alone, and a canary written just before the
     snapshot read back.
   - Argo CD public at `argocd.mediasafe.space` with Google sign-in only (same client as Vault's
     admin login), local admin disabled. Then the root token was revoked, after checking
     `generate-root -status` answers without a token.
6. **Staging app.** ✅ Done 2026-10-10 at `staging.mediasafe.space`: chart `charts/mediasafe` in
   the gitops repo, migration as an Argo Sync hook after the ExternalSecrets (a PreSync hook would
   run before the Secret exists), Valkey with `noeviction`. CI commits each image's SHA to
   staging; sign-in, a sweep and a hands-off deploy verified.
7. **NetworkPolicies.** ✅ Done 2026-10-10. Default-deny in the app namespaces with explicit
   allows, Vault reachable only from External Secrets and its own namespace, and each Gateway
   listener accepting routes only from its own namespace. Verified both ways (allowed paths
   work, others are refused) and with a forced certificate renewal. k3s applies policy to a new
   pod about a second late, so every Job waits for its network before starting work.
8. **Prod on k3s, beside Vercel.** ✅ Done 2026-10-10 at `mediasafe.space`, 2 replicas, sweep
   suspended, promoted by `promote.yml`. The first migration found the schema up to date, and
   sign-in shows real data. Merges to `main` are frozen until the cutover.
9. **Cutover.** ✅ Done 2026-10-10. Vercel's cron disabled and the prod CronJob unsuspended
   together (sweep at 09:00 UTC on k3s from 2026-10-11); Vercel's git integration disconnected,
   which ended the merge freeze. Users move to the new domain, so everyone signs in once there
   whatever the auth secret: cookies don't cross domains.
10. **Cleanup.** 🔄 The repo part is done (0b1cbc5): `vercel.json`, `scripts/build.ts` and its test
    removed (`npm run build` is `next build`; migrations run only in the cluster's Job), the Valkey
    cache handler unconditional in `next.config.ts`, the temporary `infra-migration` image trigger
    removed, README and `CLAUDE.md` rewritten for k3s. Not confirmed, three steps in Adham's
    accounts: deleting the Vercel project (after confirming Neon is not Vercel-managed), disabling
    the Google client secret Vercel used, and removing its redirect URI.
