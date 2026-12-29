targetScope = 'resourceGroup'

@description('Region of an independently approved sandbox resource group.')
param location string = resourceGroup().location

@description('Stage the Container Apps environment, two identities and an empty Key Vault.')
param foundationEnabled bool = false
@description('Add a billable dedicated Basic registry to the foundation.')
param registryEnabled bool = false
@description('Stage reviewed images with ingress disabled and a manual job. Requires the foundation.')
param workloadsEnabled bool = false

@allowed([
  'none'
  'sql'
  'cosmos'
])
@description('Choose at most one store for a new sandbox. Changing this value does not migrate or remove a previous store.')
param databaseKind string = 'none'

@description('SQL only. Display name of the designated Entra administrator group.')
param sqlAdminLogin string = ''
@description('SQL only. Object ID of that group in the current tenant.')
param sqlAdminObjectId string = ''

@description('Staging only. Dedicated ACR repository path, or fully qualified public image repository.')
param apiImageRepository string = ''
param apiImageDigest string = ''
param collectorImageRepository string = ''
param collectorImageDigest string = ''

var nameSeed = uniqueString(resourceGroup().id)

// Keep registry creation, workload staging and either database separately reviewable.
module foundation 'modules/foundation.bicep' = if (foundationEnabled) {
  name: 'fh-foundation'
  params: {
    location: location
    nameSeed: nameSeed
    createRegistry: registryEnabled
    grantRegistryPull: workloadsEnabled
  }
}

module sqlStore 'modules/sql.bicep' = if (databaseKind == 'sql') {
  name: 'fh-sql'
  params: {
    location: location
    name: 'fhsql${nameSeed}'
    adminLogin: sqlAdminLogin
    adminObjectId: sqlAdminObjectId
  }
}

module cosmosStore 'modules/cosmos.bicep' = if (databaseKind == 'cosmos') {
  name: 'fh-cosmos'
  params: {
    location: location
    name: 'fhcosmos${nameSeed}'
  }
}

module workloads 'modules/workloads.bicep' = if (foundationEnabled && workloadsEnabled) {
  name: 'fh-workloads'
  params: {
    location: location
    nameSeed: nameSeed
    environmentId: foundation!.outputs.environmentId
    apiIdentityId: foundation!.outputs.apiIdentityId
    collectorIdentityId: foundation!.outputs.collectorIdentityId
    registryLoginServer: foundation!.outputs.registryLoginServer
    apiImageRepository: apiImageRepository
    apiImageDigest: apiImageDigest
    collectorImageRepository: collectorImageRepository
    collectorImageDigest: collectorImageDigest
  }
}
