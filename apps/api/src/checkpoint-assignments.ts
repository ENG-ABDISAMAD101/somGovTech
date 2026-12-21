/**
 * Checkpoint assignment rules. Pure functions, no database access.
 *
 * - A camera belongs to one checkpoint by default.
 * - A camera may be shared by two checkpoints only when BOTH checkpoints
 *   have allowCameraSharing = true, set explicitly by an authorized admin.
 * - Checkpoint users are scoped to their assigned checkpoints by the backend.
 */

export type CheckpointAssignment = {
  id: string
  cameraIds: string[]
  allowCameraSharing: boolean
}

export type CameraConflict = { cameraId: string; checkpointId: string; reason: 'assigned_elsewhere' | 'sharing_not_enabled' }

export function findCameraConflicts(
  all: CheckpointAssignment[],
  target: { id: string; cameraIds: string[]; allowCameraSharing: boolean },
): CameraConflict[] {
  const conflicts: CameraConflict[] = []
  const wanted = [...new Set(target.cameraIds)]
  for (const cameraId of wanted) {
    for (const other of all) {
      if (other.id === target.id || !other.cameraIds.includes(cameraId)) continue
      if (target.allowCameraSharing && other.allowCameraSharing) continue
      conflicts.push({
        cameraId,
        checkpointId: other.id,
        reason: target.allowCameraSharing || other.allowCameraSharing ? 'sharing_not_enabled' : 'assigned_elsewhere',
      })
    }
  }
  return conflicts
}

export type UserScope = { role: string; checkpointIds: string[] }

/** Whether a user may read a camera through checkpoint assignments. Non-checkpoint roles are decided elsewhere. */
export function userCanUseCheckpointCamera(user: UserScope, cameraId: string, all: CheckpointAssignment[]): boolean {
  if (user.role !== 'CHECKPOINT_USER') return true
  const mine = new Set(user.checkpointIds)
  return all.some((cp) => mine.has(cp.id) && cp.cameraIds.includes(cameraId))
}

/** Only checkpoint users may hold checkpoint assignments. */
export function assignmentRoleError(role: string, checkpointIds: string[]): string | null {
  if (checkpointIds.length > 0 && role !== 'CHECKPOINT_USER') return 'Only checkpoint users can be assigned to checkpoints.'
  return null
}
