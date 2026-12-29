targetScope = 'resourceGroup'

@description('Azure region selected for the isolated staging resource group.')
param location string
@minLength(1)
@description('Stable non-secret label. Names derive from the resource group and this label.')
param nameSeed string
@description('Opt in to a dedicated, billable Basic registry for the two verified images.')
param createRegistry bool = false
@description('Grant image pull only when staging workloads from the dedicated registry.')
param grantRegistryPull bool = false

var suffix = uniqueString(resourceGroup().id, nameSeed)
var acrPullRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')

resource appEnvironment 'Microsoft.App/managedEnvironments@2025-07-01' = {
  name: 'fh-env-${suffix}'
  location: location
  properties: {
    publicNetworkAccess: 'Disabled'
    appLogsConfiguration: {
      destination: 'none'
    }
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'fh-kv-${suffix}'
  location: location
  properties: {
    tenantId: tenant().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    accessPolicies: []
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
    publicNetworkAccess: 'Disabled'
    networkAcls: {
      defaultAction: 'Deny'
      bypass: 'None'
    }
  }
}

resource apiIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'fh-api-id-${suffix}'
  location: location
}

resource collectorIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'fh-collector-id-${suffix}'
  location: location
}

// Basic serves a public network endpoint. Both anonymous pulls and registry credentials are disabled.
resource registry 'Microsoft.ContainerRegistry/registries@2025-11-01' = if (createRegistry) {
  name: 'fhacr${suffix}'
  location: location
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false
    anonymousPullEnabled: false
    publicNetworkAccess: 'Enabled'
    networkRuleBypassOptions: 'None'
    roleAssignmentMode: 'LegacyRegistryPermissions'
    policies: {
      azureADAuthenticationAsArmPolicy: {
        status: 'enabled'
      }
    }
  }
}

resource apiImagePull 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRegistry && grantRegistryPull) {
  name: guid(registry.id, apiIdentity.id, acrPullRoleId)
  scope: registry
  properties: {
    principalId: apiIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: acrPullRoleId
  }
}

resource collectorImagePull 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRegistry && grantRegistryPull) {
  name: guid(registry.id, collectorIdentity.id, acrPullRoleId)
  scope: registry
  properties: {
    principalId: collectorIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: acrPullRoleId
  }
}

output environmentId string = appEnvironment.id
output apiIdentityId string = apiIdentity.id
output collectorIdentityId string = collectorIdentity.id
output vaultId string = vault.id
output registryLoginServer string = createRegistry ? registry!.properties.loginServer : ''
