targetScope = 'resourceGroup'

@description('Globally unique name of the new SQL logical server.')
@minLength(1)
@maxLength(63)
param name string

param location string
param databaseName string = 'familyhub'

@description('Display name of the dedicated Microsoft Entra administrator group in this tenant.')
@minLength(1)
param adminLogin string

@description('Object ID of the same administrator group. Supply at deployment time.')
@minLength(36)
@maxLength(36)
param adminObjectId string

resource server 'Microsoft.Sql/servers@2023-08-01' = {
  name: name
  location: location
  properties: {
    version: '12.0'
    administrators: {
      administratorType: 'ActiveDirectory'
      azureADOnlyAuthentication: true
      principalType: 'Group'
      login: adminLogin
      sid: adminObjectId
      tenantId: tenant().tenantId
    }
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Disabled'
  }
}

resource database 'Microsoft.Sql/servers/databases@2023-08-01' = {
  parent: server
  name: databaseName
  location: location
  sku: {
    name: 'GP_S_Gen5'
    tier: 'GeneralPurpose'
    family: 'Gen5'
    capacity: 2
  }
  properties: {
    useFreeLimit: true
    freeLimitExhaustionBehavior: 'AutoPause'
    maxSizeBytes: 34359738368
    requestedBackupStorageRedundancy: 'Local'
  }
}

output databaseId string = database.id
