# Azure infrastructure candidate

The entry point is [main.bicep](main.bicep) at resource-group scope. Its [checked-in parameters](defaults.bicepparam) target zero application resources. The [architecture decision](../../docs/adr/0001-azure-hosting-and-drive-evidence.md) describes the Google Drive custody protocol, alternatives and proof-of-concept criteria.

The [migration plan](../../docs/AZURE-MIGRATION-PLAN.md) lists the source inventory, test fixtures, owners, deployment decisions, handover and rollback gates in execution order.

## Validate from the repository root

Use Node.js 22 or later and the Microsoft Bicep CLI version pinned in [the workflow](../../.github/workflows/azure-iac-check.yml). The job verifies the binary checksum. Point `BICEP_CLI` at that executable, or put `bicep` on the path, then run:

```sh
node infra/azure/validate.mjs
```

The validator compiles and lints the entry point and all four modules, builds the default parameter file and checks the resulting ARM conditions and resource properties. A template build cannot verify regional capacity, offer eligibility, Azure Policy, deployer privileges, private routing, Drive consent or an actual application image.

## Parameters and rollout boundaries

| Setting | Effect in a new resource group |
| --- | --- |
| All defaults | No resource modules selected. |
| `databaseKind = 'sql'` | Entra-only SQL logical server and one free database. Supply `sqlAdminLogin` and `sqlAdminObjectId` for a verified Entra group in this tenant. |
| `databaseKind = 'cosmos'` | One free-tier Cosmos DB for NoSQL account, one database and one partitioned container. Verify the free-tier slot is available first. |
| `foundationEnabled = true` | Consumption environment with public network access disabled, two managed identities and an empty RBAC-protected vault. The vault denies public access and bypass. |
| Foundation plus `registryEnabled = true` | Optional, billable Basic Container Registry. Its registry endpoint is network-public, authentication is required, and admin credentials and anonymous pull are disabled. Choose a different reviewed design if registry Private Link is mandatory. |
| Foundation plus `workloadsEnabled = true` | Stages an API with ingress disabled and a manual job. Supply two verified repositories and immutable SHA-256 manifest digests. The API and job use separate identities. |

With the dedicated registry, supply a path such as `candidate/api` and stage the registry first so an authorised publisher can place the reviewed manifests there. Otherwise supply a fully qualified, independently approved, publicly readable repository. Supply each digest as 64 lowercase hexadecimal characters without the prefix. The module constructs the digest reference. Use an image with a verified publisher, known contents and harmless startup. Scale-to-zero does not guarantee a staged revision will never start. The foundation switch gates both registry and workload switches.

## Before a separately approved manual deployment

1. Choose the Canadian region and an empty non-production resource group. Check offer eligibility, remaining quotas, applicable policies and current regional prices. Have the owner approve a CAD spend limit and an operator responsible for stopping the experiment. Set budget alerts and a review date. Azure budget alerts are delayed notifications rather than a billing stop. Approve any paid private endpoints/DNS, registry, vault operations, egress, restores and monitoring. Leave optional resources off until needed. [Azure budgets](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets) · [Azure pricing calculator](https://azure.microsoft.com/en-ca/pricing/calculator/)
2. Resolve VNet integration **before creating the Container Apps environment**. A later private data-plane test requires a compatible delegated subnet, private endpoints, private DNS and a verified route from each runtime identity. The template deliberately leaves those topology decisions open. Database and vault public access stay disabled. Document narrow SQL grants or Cosmos data-plane roles separately; grant collector-only secret access only when an actual integration requires it. [Container Apps networking](https://learn.microsoft.com/en-us/azure/container-apps/networking)
3. Pick one store per sandbox for its entire lifetime. Inventory the resource group first. Incremental deployments keep resources omitted on a later run. Switching the store selector in a previously used group could leave two billable stores. Reject that plan. Use a disposable separate group for the alternative only after explicit cost approval. Setting switches back to false does not stop or remove an earlier deployment.
4. Prepare local non-secret overrides from the defaults with the correct `using` path. Keep tenant-specific inputs and credentials out of Git. Review provider permissions with the operator; assigning registry-scoped pull roles requires the relevant role-assignment permission. GitHub has no Azure identity. After separate authorisation, an operator with an approved session can run the commands below with the intended subscription, resource group and path to the reviewed .bicepparam file set in the shell. Its using declaration identifies the template. Use Azure CLI 2.53.0 or later. [CLI parameter-file syntax](https://learn.microsoft.com/en-us/azure/azure-resource-manager/bicep/deploy-cli)

```sh
az deployment group what-if --subscription "$SUBSCRIPTION" --resource-group "$SANDBOX_RG" \
  --parameters "$PARAM_FILE" --mode Incremental
# After a human reviews the exact resource changes and costs:
az deployment group create --subscription "$SUBSCRIPTION" --resource-group "$SANDBOX_RG" \
  --parameters "$PARAM_FILE" --mode Incremental
```

5. Verify the actual resource inventory and policies, actual cost, private DNS, identity allow/deny paths and the recovery tests in the ADR with fictional data. Keep app log export disabled in this candidate. Future operational telemetry should contain only allowlisted stage, duration bucket, count and result codes, with bounded retention and budget. Exclude payloads, filenames, Drive identifiers, URLs, headers and credentials. Confirm platform activity-log handling separately.
6. API ingress, phone access, production sources, Drive consent, any scheduler, and an actual collector start each require activation review. Before teardown, confirm the sandbox contains only disposable assets; check retention/soft-delete charges, registry and private endpoints. Never treat a deployment-mode change as a rollback of data. Production Pages, the worker and their existing deployment workflows are independent of this candidate.
