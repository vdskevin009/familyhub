targetScope = 'resourceGroup'

param location string
@minLength(1)
param nameSeed string
param environmentId string
param apiIdentityId string
param collectorIdentityId string

@description('Empty for anonymously readable, reviewed images. Otherwise the login server from foundation.')
param registryLoginServer string
@minLength(1)
@description('With ACR use the repository path. For a public image include its registry host and repository path.')
param apiImageRepository string
@minLength(64)
@maxLength(64)
param apiImageDigest string
@minLength(1)
param collectorImageRepository string
@minLength(64)
@maxLength(64)
param collectorImageDigest string

// Image selection also requires operator verification of provenance. Pin the actual manifest.
func checkedDigest(digest string) string => empty(filter(range(0, length(digest)), i => !contains('0123456789abcdef', substring(digest, i, 1)))) ? digest : fail('Image digest must be 64 lowercase hexadecimal characters.')

var registryPrefix = empty(registryLoginServer) ? '' : '${registryLoginServer}/'
var suffix = uniqueString(resourceGroup().id, nameSeed)
var resources = {
  cpu: json('0.25')
  memory: '0.5Gi'
}

resource api 'Microsoft.App/containerApps@2024-03-01' = {
  name: 'fh-api-${suffix}'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${apiIdentityId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      registries: empty(registryLoginServer) ? [] : [
        {
          server: registryLoginServer
          identity: apiIdentityId
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'api'
          image: '${registryPrefix}${apiImageRepository}@sha256:${checkedDigest(apiImageDigest)}'
          resources: resources
        }
      ]
      // No ingress and no rule to wake the staged API.
      scale: {
        minReplicas: 0
        maxReplicas: 1
      }
    }
  }
}

resource collector 'Microsoft.App/jobs@2024-03-01' = {
  name: 'fh-collector-${suffix}'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${collectorIdentityId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 300
      replicaRetryLimit: 0
      manualTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
      }
      registries: empty(registryLoginServer) ? [] : [
        {
          server: registryLoginServer
          identity: collectorIdentityId
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'collector'
          image: '${registryPrefix}${collectorImageRepository}@sha256:${checkedDigest(collectorImageDigest)}'
          resources: resources
        }
      ]
    }
  }
}
