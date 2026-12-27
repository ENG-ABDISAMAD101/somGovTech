import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import path from 'node:path'
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { repoRoot } from './http'
import { demoRoot, isDemoMode, testRoot } from './test-env'

export type CompletedPart = { partNumber: number; etag: string }

export interface MultipartSession {
  uploadId: string
  key: string
  contentType: string
  mode: 's3' | 'local'
}

/** Inclusive byte range for HTTP Range / partial object reads. */
export type ByteRange = { start: number; end: number }

export type ObjectRangeResult = {
  stream: Readable
  size: number
  contentLength: number
  contentRange: string | null
  partial: boolean
}

export interface ObjectStorage {
  mode: 's3' | 'local'
  put(key: string, body: Buffer, contentType: string): Promise<void>
  get(key: string): Promise<Buffer>
  /** Stream object bytes; honors optional inclusive Range without loading the full file into RAM. */
  openRange(key: string, range?: ByteRange | null): Promise<ObjectRangeResult>
  head(key: string): Promise<{ size: number; contentType?: string } | null>
  /** List object keys under a prefix (recursive). Keys use '/' separators. */
  list(prefix: string): Promise<Array<{ key: string; size: number }>>
  delete?(key: string): Promise<void>
  usage(): Promise<{ objects: number; bytes: number }>
  createMultipart(key: string, contentType: string): Promise<MultipartSession>
  /** S3: presigned PUT URL. Local: null — client must PUT bytes to the API part endpoint. */
  presignUploadPart(
    session: MultipartSession,
    partNumber: number,
    expiresSec?: number,
  ): Promise<{ url: string | null; headers: Record<string, string> }>
  uploadPartLocal(session: MultipartSession, partNumber: number, body: Buffer): Promise<CompletedPart>
  completeMultipart(session: MultipartSession, parts: CompletedPart[]): Promise<{ size: number }>
  abortMultipart(session: MultipartSession): Promise<void>
  /** Signed GET for S3; local returns null (serve via authenticated API). */
  signedGetUrl(key: string, expiresSec?: number): Promise<string | null>
  /** Single-object presigned PUT (small files such as events JSON). Local returns null. */
  presignPut(key: string, expiresSec?: number): Promise<string | null>
}

export function parseBytesRange(header: string | undefined, size: number): ByteRange | null {
  if (!header || size <= 0) return null
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!m) return null
  let start = m[1] === '' ? NaN : Number(m[1])
  let end = m[2] === '' ? NaN : Number(m[2])
  if (Number.isNaN(start) && Number.isNaN(end)) return null
  if (Number.isNaN(start)) {
    // suffix: bytes=-N
    const suffix = end
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else if (Number.isNaN(end)) {
    end = size - 1
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= size) return null
  end = Math.min(end, size - 1)
  return { start, end }
}

async function walk(dir: string): Promise<{ objects: number; bytes: number }> {
  let objects = 0
  let bytes = 0
  let entries: string[] = []
  try {
    entries = await readdir(dir)
  } catch {
    return { objects, bytes }
  }
  for (const entry of entries) {
    const full = path.join(dir, entry)
    const info = await stat(full)
    if (info.isDirectory()) {
      const nested = await walk(full)
      objects += nested.objects
      bytes += nested.bytes
    } else {
      objects += 1
      bytes += info.size
    }
  }
  return { objects, bytes }
}

function local(root: string): ObjectStorage {
  const mpRoot = path.join(root, '.multipart')

  async function partPath(uploadId: string, partNumber: number) {
    const dir = path.join(mpRoot, uploadId)
    await mkdir(dir, { recursive: true })
    return path.join(dir, `part-${String(partNumber).padStart(5, '0')}`)
  }

  return {
    mode: 'local',
    async put(key, body) {
      const full = path.join(root, key)
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, body)
    },
    async get(key) {
      return readFile(path.join(root, key))
    },
    async list(prefix) {
      const out: Array<{ key: string; size: number }> = []
      const walk = async (dir: string, rel: string) => {
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
        for (const entry of entries) {
          const childRel = rel ? `${rel}/${entry.name}` : entry.name
          if (entry.isDirectory()) await walk(path.join(dir, entry.name), childRel)
          else if (entry.isFile() && childRel.startsWith(prefix)) out.push({ key: childRel, size: (await stat(path.join(dir, entry.name))).size })
        }
      }
      await walk(root, '')
      return out
    },
    async openRange(key, range) {
      const full = path.join(root, key)
      const info = await stat(full)
      if (!info.isFile()) throw new Error('Object not found')
      const size = info.size
      if (!range) {
        return {
          stream: createReadStream(full),
          size,
          contentLength: size,
          contentRange: null,
          partial: false,
        }
      }
      const start = Math.max(0, range.start)
      const end = Math.min(size - 1, range.end)
      if (start > end || start >= size) throw new Error('Invalid range')
      return {
        stream: createReadStream(full, { start, end }),
        size,
        contentLength: end - start + 1,
        contentRange: `bytes ${start}-${end}/${size}`,
        partial: true,
      }
    },
    async head(key) {
      try {
        const info = await stat(path.join(root, key))
        if (!info.isFile()) return null
        return { size: info.size }
      } catch {
        return null
      }
    },
    async delete(key) {
      try {
        await rm(path.join(root, key), { force: true })
      } catch {
        /* ignore */
      }
    },
    usage: () => walk(root),
    async createMultipart(key, contentType) {
      const uploadId = randomUUID()
      const dir = path.join(mpRoot, uploadId)
      await mkdir(dir, { recursive: true })
      await writeFile(
        path.join(dir, 'meta.json'),
        JSON.stringify({ key, contentType, createdAt: new Date().toISOString() }),
        'utf8',
      )
      return { uploadId, key, contentType, mode: 'local' }
    },
    async presignUploadPart() {
      return { url: null, headers: { 'content-type': 'application/octet-stream' } }
    },
    async uploadPartLocal(session, partNumber, body) {
      if (partNumber < 1 || partNumber > 10000) throw new Error('Invalid part number')
      const full = await partPath(session.uploadId, partNumber)
      await writeFile(full, body)
      const etag = createHash('md5').update(body).digest('hex')
      return { partNumber, etag }
    },
    async completeMultipart(session, parts) {
      const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber)
      if (!sorted.length) throw new Error('No parts to complete')
      const chunks: Buffer[] = []
      let size = 0
      for (const part of sorted) {
        const full = path.join(mpRoot, session.uploadId, `part-${String(part.partNumber).padStart(5, '0')}`)
        const buf = await readFile(full)
        chunks.push(buf)
        size += buf.length
      }
      const out = path.join(root, session.key)
      await mkdir(path.dirname(out), { recursive: true })
      await writeFile(out, Buffer.concat(chunks))
      await rm(path.join(mpRoot, session.uploadId), { recursive: true, force: true })
      return { size }
    },
    async abortMultipart(session) {
      await rm(path.join(mpRoot, session.uploadId), { recursive: true, force: true })
    },
    async signedGetUrl() {
      return null
    },
    async presignPut() {
      return null
    },
  }
}

function s3Storage(client: S3Client, bucket: string): ObjectStorage {
  return {
    mode: 's3',
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }))
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    },
    async list(prefix) {
      const out: Array<{ key: string; size: number }> = []
      let token: string | undefined
      do {
        const res = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }))
        for (const obj of res.Contents ?? []) if (obj.Key) out.push({ key: obj.Key, size: obj.Size ?? 0 })
        token = res.IsTruncated ? res.NextContinuationToken : undefined
      } while (token)
      return out
    },
    async get(key) {
      const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
      const bytes = await res.Body?.transformToByteArray()
      if (!bytes) throw new Error('Empty object')
      return Buffer.from(bytes)
    },
    async openRange(key, range) {
      const head = await this.head(key)
      if (!head) throw new Error('Object not found')
      const size = head.size
      const cmd: ConstructorParameters<typeof GetObjectCommand>[0] = { Bucket: bucket, Key: key }
      let partial = false
      let start = 0
      let end = size - 1
      if (range) {
        start = Math.max(0, range.start)
        end = Math.min(size - 1, range.end)
        if (start > end || start >= size) throw new Error('Invalid range')
        cmd.Range = `bytes=${start}-${end}`
        partial = true
      }
      const res = await client.send(new GetObjectCommand(cmd))
      const body = res.Body as Readable | undefined
      if (!body) throw new Error('Empty object')
      const contentLength = partial ? end - start + 1 : size
      return {
        stream: body,
        size,
        contentLength,
        contentRange: partial ? `bytes ${start}-${end}/${size}` : null,
        partial,
      }
    },
    async head(key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
        return { size: res.ContentLength ?? 0, contentType: res.ContentType }
      } catch {
        return null
      }
    },
    async usage() {
      return { objects: 0, bytes: 0 }
    },
    async createMultipart(key, contentType) {
      const res = await client.send(
        new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
      )
      if (!res.UploadId) throw new Error('Failed to create multipart upload')
      return { uploadId: res.UploadId, key, contentType, mode: 's3' }
    },
    async presignUploadPart(session, partNumber, expiresSec = 24 * 3600) {
      const cmd = new UploadPartCommand({
        Bucket: bucket,
        Key: session.key,
        UploadId: session.uploadId,
        PartNumber: partNumber,
      })
      const url = await getSignedUrl(client, cmd, { expiresIn: expiresSec })
      return { url, headers: {} }
    },
    async uploadPartLocal(session, partNumber, body) {
      // Browser-friendly proxy: API forwards the part to S3 so R2 CORS is not required
      if (partNumber < 1 || partNumber > 10000) throw new Error('Invalid part number')
      const res = await client.send(
        new UploadPartCommand({
          Bucket: bucket,
          Key: session.key,
          UploadId: session.uploadId,
          PartNumber: partNumber,
          Body: body,
        }),
      )
      const etag = (res.ETag || '').replaceAll('"', '')
      if (!etag) throw new Error(`S3 UploadPart missing ETag for part ${partNumber}`)
      return { partNumber, etag }
    },
    async completeMultipart(session, parts) {
      const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber)
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: bucket,
          Key: session.key,
          UploadId: session.uploadId,
          MultipartUpload: {
            // R2/S3 expect quoted ETags in CompleteMultipartUpload
            Parts: sorted.map((p) => {
              const raw = String(p.etag || '').replaceAll('"', '')
              return { ETag: `"${raw}"`, PartNumber: p.partNumber }
            }),
          },
        }),
      )
      const head = await this.head(session.key)
      return { size: head?.size ?? 0 }
    },
    async abortMultipart(session) {
      await client.send(
        new AbortMultipartUploadCommand({
          Bucket: bucket,
          Key: session.key,
          UploadId: session.uploadId,
        }),
      )
    },
    async signedGetUrl(key, expiresSec = 3600) {
      const cmd = new GetObjectCommand({ Bucket: bucket, Key: key })
      return getSignedUrl(client, cmd, { expiresIn: expiresSec })
    },
    async presignPut(key, expiresSec = 3600) {
      // No ContentType in the signature: the browser sends application/octet-stream for every upload.
      const cmd = new PutObjectCommand({ Bucket: bucket, Key: key })
      return getSignedUrl(client, cmd, { expiresIn: expiresSec })
    },
  }
}

/** Files on this machine's disk. The vision worker writes copies here, which are far quicker to serve. */
export function createDiskCache(): ObjectStorage {
  if (process.env.NODE_ENV === 'test') return local(path.join(testRoot(), 'object-store'))
  if (isDemoMode()) return local(path.join(demoRoot(), 'object-store'))
  return local(path.join(repoRoot(), 'data', 'object-store'))
}

export async function createStorage(): Promise<ObjectStorage> {
  // Tests always use a disposable temp folder and never reach S3, whatever the environment holds.
  if (process.env.NODE_ENV === 'test') return local(path.join(testRoot(), 'object-store'))
  if (isDemoMode()) return local(path.join(demoRoot(), 'object-store'))
  const fallback = local(path.join(repoRoot(), 'data', 'object-store'))
  if (!process.env.S3_ENDPOINT || !process.env.S3_ACCESS_KEY || !process.env.S3_SECRET_KEY) return fallback
  const bucket = process.env.S3_BUCKET || 'somgov'
  const client = new S3Client({
    region: process.env.S3_REGION || 'auto',
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY,
      secretAccessKey: process.env.S3_SECRET_KEY,
    },
  })
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }))
  } catch {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }))
    } catch {
      return fallback
    }
  }
  return s3Storage(client, bucket)
}

/** MP4/MOV ftyp sniff — rejects non-video garbage early. */
export function looksLikeVideoContainer(buf: Buffer): boolean {
  if (buf.length < 12) return false
  // ISO BMFF: size(4) + 'ftyp'
  if (buf.toString('ascii', 4, 8) === 'ftyp') return true
  // Some MOVs place ftyp slightly later — scan first 64 bytes
  const head = buf.subarray(0, Math.min(64, buf.length)).toString('ascii')
  return head.includes('ftyp')
}

export const VISION_PART_SIZE = 16 * 1024 * 1024
export const VISION_MAX_UPLOAD_BYTES = Number(process.env.VISION_MAX_UPLOAD_BYTES || 2 * 1024 * 1024 * 1024)
