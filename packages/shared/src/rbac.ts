export const ROLES = [
  'SUPER_ADMIN',
  'ADMIN',
  'TRAFFIC_USER',
  'CHECKPOINT_USER',
  'PUBLIC',
] as const

export type Role = (typeof ROLES)[number]

export const PERMISSIONS = [
  'vehicle:read',
  'vehicle:write',
  'owner:read',
  'tax:read',
  'tax:write',
  'license:read',
  'license:write',
  'camera:view',
  'camera:manage',
  'checkpoint:read',
  'checkpoint:operate',
  'traffic:read',
  'traffic:operate',
  'detection:read',
  'inspection:write',
  'document:read',
  'document:write',
  'user:manage',
  'ministry:manage',
  'audit:read',
  'system:manage',
  'assistant:use',
  'report:read',
  'revenue:read',
  'review:write',
  'demo:run',
] as const

export type Permission = (typeof PERMISSIONS)[number]

const ALL = [...PERMISSIONS]

const ADMIN: Permission[] = ALL.filter((p) => p !== 'system:manage')

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  SUPER_ADMIN: ALL,
  ADMIN,
  TRAFFIC_USER: [
    'vehicle:read',
    'camera:view',
    'traffic:read',
    'traffic:operate',
    'detection:read',
    'report:read',
    'assistant:use',
  ],
  CHECKPOINT_USER: [
    'vehicle:read',
    'owner:read',
    'tax:read',
    'license:read',
    'camera:view',
    'checkpoint:read',
    'checkpoint:operate',
    'detection:read',
    'inspection:write',
    'report:read',
    'review:write',
    'assistant:use',
  ],
  PUBLIC: ['assistant:use', 'traffic:read'],
}

export interface AuthUser {
  id: string
  name: string
  email: string
  role: Role
  districts: string[]
  checkpointIds: string[]
  ministryIds: string[]
  disabled?: boolean
}

export interface ResourceScope {
  district?: string | null
  checkpointId?: string | null
  ministryId?: string | null
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission)
}

export function withinScope(user: AuthUser, resource: ResourceScope): boolean {
  if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') return true
  if (resource.checkpointId && user.checkpointIds.length > 0) {
    if (!user.checkpointIds.includes(resource.checkpointId)) return false
  }
  if (resource.district && user.districts.length > 0) {
    if (!user.districts.includes(resource.district)) return false
  }
  if (resource.ministryId && user.ministryIds.length > 0 && user.role !== 'PUBLIC') {
    if (!user.ministryIds.includes(resource.ministryId)) return false
  }
  return true
}

export function homeForRole(role: Role): string {
  if (role === 'TRAFFIC_USER') return '/traffic'
  if (role === 'CHECKPOINT_USER') return '/checkpoints'
  if (role === 'PUBLIC') return '/'
  return '/command'
}
