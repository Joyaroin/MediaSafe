# 0004 — Keep cluster secrets in git with SOPS and retire Vault

- **Status:** Accepted, done 2026-12-03. The R2 snapshot bucket goes after its last snapshot
  expires (about 2026-12-17), and `/mnt/vault-data` on `hermit` after 2027-01-02
- **Date:** 2026-12-03
- **Amends:** [ADR 0001](0001-deploy-to-k3s-on-linode-with-gitops.md), for where secrets live,
  [ADR 0002](0002-run-k3s-at-home-behind-a-cloudflare-tunnel.md), for Vault with External Secrets,
  unsealing by hand and R2 for Vault snapshots, and [ADR 0003](0003-run-the-cluster-on-one-node.md),
  for Vault's place on `hermit`. Their GitOps, Argo CD and Helm decisions stand.

## Context

The cluster has 9 secrets, all static: the app's settings and image pull credential for each
environment, and tokens for the tunnel, cert-manager's DNS challenge, the Tailscale operator,
Argo CD's Google sign-in and Argo CD's read access to Forgejo. Nothing uses Vault's dynamic
secrets, leases or audit log, and the app never talks to Vault; External Secrets copies each value
into a Kubernetes Secret, which is what the pods read.

ADR 0002 accepted unsealing Vault by hand after every restart. In practice a restart of `hermit`
leaves Vault sealed until someone notices. From about 2026-11-20 until 2026-12-03 it stayed
sealed: all 9 ExternalSecrets stopped refreshing, the nightly snapshot to R2 failed every night,
and nothing alerted. The apps kept running only because Kubernetes kept the last copy of each
Secret.

ADR 0001 chose this stack for portfolio and learning, with Vault named as part of that. Dropping
Vault trades that piece away. GitOps with Argo CD and Helm stays; secrets move to SOPS, which is a
common pattern in GitOps setups in its own right.

## Decision

Each Secret is a manifest in `morioh-cho-gitops`, named `*.enc.yaml`, next to the app that uses
it. SOPS encrypts its `data` and `stringData` with one age key, so names, labels and sync-wave
annotations stay readable. Argo CD decrypts at sync through KSOPS, a kustomize plugin installed
into its repo-server.

| | Vault + External Secrets | SOPS |
|---|---|---|
| **Where values live** | Vault's KV store (`kv/infra/*`, `kv/mediasafe/*`) on a 10 GB volume on `hermit` | Encrypted files in `morioh-cho-gitops` |
| **Key** | One unseal key in Bitwarden, typed in after every restart | One age key in Bitwarden (`homelab/sops-age-key`) and in the cluster (`argocd/sops-age`) |
| **How values reach the cluster** | External Secrets, 6 SecretStores, hourly refresh | Argo CD decrypts with KSOPS at sync |
| **Backup** | Nightly Raft snapshot to R2 | Git history; the key in Bitwarden |
| **After a reboot** | Unseal by hand | Nothing |
| **Changing a value** | Write to Vault, wait for the refresh, restart the app | `sops edit`, commit, restart the app |

Every secret the cluster runs with lives in `morioh-cho-gitops`, including those of the Forgejo
projects, under `secrets/projects/<repo>/<env>/`. Project repos never hold encrypted secrets:
one age key serves the whole cluster and agents merge project repos, so a project repo that
could run KSOPS could copy an encrypted platform Secret out of the public gitops repo and have
Argo CD decrypt it into its own namespace. CI secrets stay in Forgejo and GitHub, where jobs read
them.

The migration moves one secret per commit while Vault keeps running, so any step can be reverted.
Vault, External Secrets, the snapshot CronJob, `infra/vault` and the `bootstrap/vault-*` scripts
are removed only after the last ExternalSecret is gone.

## Consequences

- **A reboot needs no manual step**, and there is no snapshot job to fail quietly.
- **The age key is the one thing to protect.** Losing it means re-entering every secret from its
  source; leaking it exposes every encrypted commit, past and future, until the secrets
  themselves are changed and re-encrypted with a new key.
- **The repo stays public**, which is how SOPS is meant to be used: values are encrypted, but
  secret names and key names are readable by anyone. Argo CD reads the repo without credentials,
  so going private later needs a repository credential first, and anything already pushed should
  be treated as public anyway.
- **No audit log of who read a secret, and no per-namespace Vault roles.** Kubernetes RBAC on the
  Secret is the only boundary, which is where it already ended once External Secrets had copied a
  value.
- **The portfolio loses Vault** and gains SOPS with KSOPS.
