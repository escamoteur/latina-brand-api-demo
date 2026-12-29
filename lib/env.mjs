import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function stripQuotes(value) {
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

/**
 * Loads key=value pairs from .env into process.env without overwriting
 * variables that are already set in the environment.
 */
export function loadEnv(envPath = path.join(REPO_ROOT, '.env')) {
  const loaded = {}
  if (!fs.existsSync(envPath)) {
    return loaded
  }

  const content = fs.readFileSync(envPath, 'utf8')
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }

    const eqIndex = line.indexOf('=')
    if (eqIndex <= 0) {
      continue
    }

    const key = line.slice(0, eqIndex).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue
    }

    const rawValue = line.slice(eqIndex + 1).trim()
    const value = stripQuotes(rawValue)

    if (process.env[key] === undefined) {
      process.env[key] = value
      loaded[key] = value
    }
  }

  return loaded
}

/**
 * Masks an API key so callers only ever see a safe prefix.
 * Returns null if no usable key is provided.
 */
export function maskApiKey(key) {
  if (typeof key !== 'string') {
    return null
  }
  const trimmed = key.trim()
  if (!trimmed || trimmed === 'lugc_live_replace_me') {
    return null
  }

  const prefixMatch = trimmed.match(/^(lugc_[a-z]+_[A-Za-z0-9]{0,8})/)
  if (prefixMatch) {
    return `${prefixMatch[1]}...`
  }

  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}...`
  }
  return `${trimmed.slice(0, 8)}...`
}

export function isConfiguredApiKey(key) {
  if (typeof key !== 'string') {
    return false
  }
  const trimmed = key.trim()
  return trimmed.length > 0 && trimmed !== 'lugc_live_replace_me'
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export function isLoopbackHost(hostname) {
  if (typeof hostname !== 'string') {
    return false
  }
  return LOOPBACK_HOSTS.has(hostname.toLowerCase())
}

export function normalizeBaseUrl(rawUrl) {
  const fallback = 'https://latinaugc.com'
  const candidate = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : fallback
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error(`Invalid base URL: ${candidate}`)
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`)
  }

  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    throw new Error('Remote base URLs must use https://')
  }

  // Strip any path, query, hash, or embedded credentials and return canonical origin
  return parsed.origin
}
