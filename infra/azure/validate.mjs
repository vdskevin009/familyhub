import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const cli = process.env.BICEP_CLI || 'bicep';

function bicep(...args) {
  return execFileSync(cli, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 16 * 1024 * 1024,
  });
}

// The root may only create these four conditional local modules. Compare the actual
// compiled conditions, so changing an opt-in to an unconditional deployment fails CI.
function checkModules(template, parameters) {
  const defaults = {
    foundationEnabled: false,
    registryEnabled: false,
    workloadsEnabled: false,
    databaseKind: 'none',
  };
  for (const [name, expected] of Object.entries(defaults)) {
    assert.equal(template.parameters[name]?.defaultValue, expected, 'Template default for ' + name);
    assert.equal(parameters[name]?.value, expected, 'Example setting for ' + name);
  }
  assert.deepEqual([...template.parameters.databaseKind.allowedValues].sort(), ['cosmos', 'none', 'sql']);

  const guards = new Map([
    ['Microsoft.KeyVault/vaults', "[parameters('foundationEnabled')]"],
    ['Microsoft.Sql/servers', "[equals(parameters('databaseKind'),'sql')]"],
    ['Microsoft.DocumentDB/databaseAccounts', "[equals(parameters('databaseKind'),'cosmos')]"],
    ['Microsoft.App/containerApps', "[and(parameters('foundationEnabled'),parameters('workloadsEnabled'))]"],
  ]);
  const deployments = Object.values(template.resources);
  assert.equal(deployments.length, guards.size, 'Unexpected root resource count');
  for (const deployment of deployments) {
    assert.equal(deployment.type, 'Microsoft.Resources/deployments');
    const nested = deployment.properties.template;
    const resources = Object.values(nested.resources);
    const gate = resources.map(resource => resource.type).find(type => guards.has(type));
    assert.ok(gate, 'Unexpected or duplicate module');
    assert.equal(deployment.condition?.replaceAll(/\s/g, ''), guards.get(gate), gate + ' opt-in');
    if (gate === 'Microsoft.KeyVault/vaults') {
      assert.equal(deployment.properties.parameters.createRegistry?.value, "[parameters('registryEnabled')]");
    }
    guards.delete(gate);
    for (const resource of resources) checkResource(resource, nested);
  }
}

function expectProperties(properties, values, type) {
  for (const [name, expected] of Object.entries(values)) {
    assert.deepEqual(properties[name], expected, type + '.' + name);
  }
}

// This is an allowlist for the proposed footprint. New resource types, secret
// values, storage accounts and firewall exceptions require a separate review.
function checkResource(resource, template) {
  const { type, properties = {} } = resource;
  const serialized = JSON.stringify(properties);
  assert.doesNotMatch(serialized, /"((administratorLogin|registry)Password|passwordSecretRef|secretStoreComponent|listKeys)"\s*:/i);
  assert.doesNotMatch(serialized, /"0\.0\.0\.0(?:\/0)?"/);
  assert.doesNotMatch(serialized, /\blist(?:keys|credentials|secrets)\(/i);
  if (type === 'Microsoft.App/containerApps' || type === 'Microsoft.App/jobs') {
    assert.equal(resource.identity?.type, 'UserAssigned', 'Workload identity');
    assert.equal(properties.template.containers.length, 1, 'One reviewed image per workload');
    assert.match(properties.template.containers[0].image, /@sha256:/, 'Immutable image reference');
  }
  switch (type) {
    case 'Microsoft.ManagedIdentity/userAssignedIdentities':
      break;
    case 'Microsoft.KeyVault/vaults':
      expectProperties(properties, { publicNetworkAccess: 'Disabled', enableRbacAuthorization: true }, type);
      expectProperties(properties.networkAcls, { defaultAction: 'Deny', bypass: 'None' }, type);
      assert.deepEqual(properties.accessPolicies, []);
      assert.equal(properties.enablePurgeProtection, true);
      break;
    case 'Microsoft.App/managedEnvironments':
      assert.equal(properties.publicNetworkAccess, 'Disabled');
      assert.equal(properties.appLogsConfiguration?.destination, 'none');
      assert.deepEqual(properties.workloadProfiles.map(profile => profile.workloadProfileType), ['Consumption']);
      break;
    case 'Microsoft.ContainerRegistry/registries':
      assert.equal(resource.condition, "[parameters('createRegistry')]");
      assert.equal(resource.sku.name, 'Basic');
      assert.equal(properties.networkRuleBypassOptions, 'None');
      expectProperties(properties, { adminUserEnabled: false, anonymousPullEnabled: false }, type);
      break;
    case 'Microsoft.Authorization/roleAssignments': {
      const expression = properties.roleDefinitionId;
      const variable = /^\[variables\('([^']+)'\)\]$/.exec(expression);
      const role = variable ? template.variables[variable[1]] : expression;
      assert.equal(role?.replaceAll(/\s/g, '').toLowerCase(),
        "[subscriptionresourceid('microsoft.authorization/roledefinitions','7f951dda-4ed3-4680-a7ca-43fe172d538d')]",
        'Only AcrPull is expected');
      const scopedType = template.resources[resource.scope]?.type;
      assert.ok(scopedType === 'Microsoft.ContainerRegistry/registries' ||
        /Microsoft\.ContainerRegistry\/registries/i.test(resource.scope ?? ''), 'AcrPull requires registry scope');
      assert.equal(properties.principalType, 'ServicePrincipal');
      assert.equal(resource.condition?.replaceAll(/\s/g, ''), "[and(parameters('createRegistry'),parameters('grantRegistryPull'))]");

      break;
    }
    case 'Microsoft.Sql/servers':
      assert.equal(properties.publicNetworkAccess, 'Disabled');
      assert.equal(properties.administrators.azureADOnlyAuthentication, true);
      assert.ok(!('administratorLoginPassword' in properties));
      break;
    case 'Microsoft.Sql/servers/databases':
      assert.equal(resource.sku.name, 'GP_S_Gen5');
      expectProperties(properties, {
        useFreeLimit: true, freeLimitExhaustionBehavior: 'AutoPause',
        maxSizeBytes: 34359738368, requestedBackupStorageRedundancy: 'Local',
      }, type);
      break;
    case 'Microsoft.DocumentDB/databaseAccounts':
      expectProperties(properties, {
        enableFreeTier: true, disableLocalAuth: true, publicNetworkAccess: 'Disabled', networkAclBypass: 'None',
      }, type);
      assert.ok(properties.capacity.totalThroughputLimit > 0 && properties.capacity.totalThroughputLimit <= 1000);
      assert.equal(properties.locations.length, 1);
      break;
    case 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases':
      assert.equal(properties.options.throughput, 400);
      break;
    case 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers':
      assert.deepEqual(properties.resource.partitionKey.paths, ['/householdId']);
      assert.equal(properties.resource.defaultTtl, undefined, 'History must not expire automatically');
      break;
    case 'Microsoft.App/containerApps':
      assert.deepEqual(properties.configuration?.secrets ?? [], []);
      assert.equal(properties.configuration?.ingress, undefined, 'API ingress must remain off');
      assert.equal(properties.workloadProfileName, 'Consumption');
      expectProperties(properties.template.scale, { minReplicas: 0, maxReplicas: 1 }, type);
      break;
    case 'Microsoft.App/jobs':
      assert.deepEqual(properties.configuration.secrets ?? [], []);
      assert.equal(properties.workloadProfileName, 'Consumption');
      expectProperties(properties.configuration, { triggerType: 'Manual', replicaRetryLimit: 0, replicaTimeout: 300 }, type);
      expectProperties(properties.configuration.manualTriggerConfig, { parallelism: 1, replicaCompletionCount: 1 }, type);
      assert.equal(properties.configuration.scheduleTriggerConfig, undefined);
      assert.equal(properties.configuration.eventTriggerConfig, undefined);
      break;
    default:
      assert.fail('Unexpected Azure resource: ' + type);
  }
}

const sources = readdirSync(root, { recursive: true }).filter(name => name.endsWith('.bicep')).sort();
for (const source of sources) {
  console.log('Lint and build ' + source);
  bicep('lint', source, '--no-restore');
  bicep('build', source, '--no-restore', '--stdout');
}
const output = JSON.parse(bicep('build-params', 'defaults.bicepparam', '--bicep-file', 'main.bicep', '--no-restore', '--stdout'));
const template = JSON.parse(output.templateJson);
const parameters = JSON.parse(output.parametersJson).parameters;
checkModules(template, parameters);
console.log('Disabled defaults, four deployment gates and nested resource policies passed.');
