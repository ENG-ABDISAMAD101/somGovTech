import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  assignmentRoleError,
  findCameraConflicts,
  userCanUseCheckpointCamera,
  type CheckpointAssignment,
} from './checkpoint-assignments'

const existing: CheckpointAssignment[] = [
  { id: 'cp-a', cameraIds: ['cam-1'], allowCameraSharing: false },
  { id: 'cp-b', cameraIds: ['cam-2'], allowCameraSharing: true },
]

describe('camera assignment conflicts', () => {
  it('allows a free camera', () => {
    assert.deepEqual(findCameraConflicts(existing, { id: 'cp-c', cameraIds: ['cam-3'], allowCameraSharing: false }), [])
  })

  it('blocks a camera already on another checkpoint by default', () => {
    const c = findCameraConflicts(existing, { id: 'cp-c', cameraIds: ['cam-1'], allowCameraSharing: false })
    assert.deepEqual(c, [{ cameraId: 'cam-1', checkpointId: 'cp-a', reason: 'assigned_elsewhere' }])
  })

  it('blocks sharing when only one side enables it', () => {
    const c = findCameraConflicts(existing, { id: 'cp-c', cameraIds: ['cam-2'], allowCameraSharing: false })
    assert.equal(c.length, 1)
    assert.equal(c[0].reason, 'sharing_not_enabled')
  })

  it('allows sharing only when both checkpoints enable it', () => {
    const shared: CheckpointAssignment[] = [{ id: 'cp-x', cameraIds: ['cam-9'], allowCameraSharing: true }]
    assert.deepEqual(findCameraConflicts(shared, { id: 'cp-y', cameraIds: ['cam-9'], allowCameraSharing: true }), [])
  })

  it('ignores the checkpoint being edited', () => {
    assert.deepEqual(findCameraConflicts(existing, { id: 'cp-a', cameraIds: ['cam-1'], allowCameraSharing: false }), [])
  })
})

describe('checkpoint user camera access', () => {
  it('lets a checkpoint user use only cameras on their own checkpoint', () => {
    const officer = { role: 'CHECKPOINT_USER', checkpointIds: ['cp-a'] }
    assert.equal(userCanUseCheckpointCamera(officer, 'cam-1', existing), true)
    assert.equal(userCanUseCheckpointCamera(officer, 'cam-2', existing), false)
  })

  it('denies a checkpoint user with no assignment', () => {
    assert.equal(userCanUseCheckpointCamera({ role: 'CHECKPOINT_USER', checkpointIds: [] }, 'cam-1', existing), false)
  })

  it('does not restrict non-checkpoint roles here', () => {
    assert.equal(userCanUseCheckpointCamera({ role: 'ADMIN', checkpointIds: [] }, 'cam-2', existing), true)
  })
})

describe('assignment role rule', () => {
  it('rejects checkpoint assignments for non-checkpoint roles', () => {
    assert.ok(assignmentRoleError('TRAFFIC_USER', ['cp-a']))
    assert.equal(assignmentRoleError('CHECKPOINT_USER', ['cp-a']), null)
    assert.equal(assignmentRoleError('ADMIN', []), null)
  })
})
