/** Camera Vision scene / job types — shared between API and web. */

export const VISION_SCENE_STATUSES = [
  'UPLOADING',
  'QUEUED',
  'ANALYZING',
  'READY',
  'FAILED',
] as const

export type VisionSceneStatus = (typeof VISION_SCENE_STATUSES)[number]

export const VISION_JOB_STATUSES = ['queued', 'running', 'completed', 'failed'] as const
export type VisionJobStatus = (typeof VISION_JOB_STATUSES)[number]

/** Overlay color for tax: DB uses GRAY for unknown; UI shows BLUE. */
export type VisionTaxColor = 'GREEN' | 'RED' | 'BLUE'

export function taxStatusToOverlayColor(status: string | null | undefined): VisionTaxColor {
  if (status === 'GREEN') return 'GREEN'
  if (status === 'RED') return 'RED'
  return 'BLUE'
}

export const VISION_CAMERAS = [
  { id: 'cam-km4', name: 'KM4 North' },
  { id: 'cam-km4-south', name: 'KM4 South' },
  { id: 'cam-km5', name: 'KM5 Junction' },
  { id: 'cam-hodan', name: 'Hodan' },
  { id: 'cam-bakara', name: 'Bakara Market' },
  { id: 'cam-maka', name: 'Maka Al Mukarama' },
  { id: 'cam-custom', name: 'Custom Camera' },
] as const

export const NOT_A_VIOLATION_VISION =
  'Vehicle detections and plate reads do not establish a tax or legal violation.'
