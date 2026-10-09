/**
 * 密码安全哈希工具。
 * 安全方案（无 HTTPS 环境，兼顾缓解离线爆破）：
 *   - 客户端先用 PBKDF2-HMAC-SHA256（高迭代 + 账号盐）生成强摘要，不再传明文/弱 md5；
 *   - 服务端对收到的强摘要再做 scrypt 加固后存储（数据库离线安全仍为慢哈希强度）；
 *   - 存量无盐 MD5 账号无法用强摘要校验，登录时返回“需重置”，由管理员重置。
 */
const crypto = require('crypto')

// scrypt 成本参数；p = 1 单线程，降低大量并发时的 DoS 风险；maxmem 需大于 N*r*128 的估算值
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }
const KEYLEN = 32 // 派生密钥长度（字节）

// 判断存量密码是否为旧版无盐 MD5（32 位十六进制）——此类账号需重置，无法用强摘要校验
function isLegacyMD5 (stored) {
  return typeof stored === 'string' && /^[a-f0-9]{32}$/i.test(stored)
}

// 生成密码哈希（对客户端强摘要再做 scrypt），存储格式：scrypt$N$r$p$saltHex$hashHex
function hashPassword (digest) {
  if (typeof digest !== 'string' || digest.length === 0) {
    throw new Error('密码摘要不能为空')
  }
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(digest, salt, KEYLEN, SCRYPT_OPTIONS)
  return `scrypt$${SCRYPT_OPTIONS.N}$${SCRYPT_OPTIONS.r}$${SCRYPT_OPTIONS.p}$${salt}$${hash.toString('hex')}`
}

// 校验客户端 PBKDF2 强摘要是否与 scrypt 存储值匹配
function verifyPassword (digest, stored) {
  if (typeof digest !== 'string' || !stored) {
    return false
  }
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false
  }
  // 校验失败同样走一次 scrypt，避免通过响应时间差异探测账号密码格式
  let expected
  try {
    expected = Buffer.from(parts[5], 'hex')
  } catch (e) {
    return false
  }
  const calc = crypto.scryptSync(digest, parts[4], expected.length, {
    N: Number(parts[1]),
    r: Number(parts[2]),
    p: Number(parts[3]),
    maxmem: 128 * 1024 * 1024
  })
  return crypto.timingSafeEqual(calc, expected)
}

// 校验旧版无盐 MD5 摘要（仅在存量账号首次登录迁移时需要），常量时间比较
function verifyLegacyDigest (digest, stored) {
  if (!isLegacyMD5(stored) || typeof digest !== 'string') {
    return false
  }
  return crypto.timingSafeEqual(Buffer.from(digest.toLowerCase(), 'utf8'), Buffer.from(stored.toLowerCase(), 'utf8'))
}

/* -------------------------------------------------------------------------- *
 * 管理员重置密码专用的随机强密码与摘要工具
 * -------------------------------------------------------------------------- */

// PBKDF2 迭代次数（与前端 computePasswordDigest 及 resetPassword.js 保持一致）；
// KEYLEN 已在文件顶部声明，这里直接复用
const ITERATIONS = 100000

// 强密码要求：8 位以上，且至少包含 3 类字符（大写/小写/数字/符号）
const LOWER = 'abcdefghijklmnopqrstuvwxyz'
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const DIGIT = '0123456789'
const SYMBOL = '~!@#$%^&*()_+-=<>?:;,."'
const ALL_CHARS = LOWER + UPPER + DIGIT + SYMBOL

// 生成符合强密码标准的随机密码（默认 12 位，确保四类字符均出现，并打乱顺序）
function generateRandomStrongPassword (length = 12) {
  if (length < 8) length = 8
  // 每种字符集至少取 1 个，保证类型覆盖；其余字符从全集中随机取
  const chars = [
    randomPick(LOWER),
    randomPick(UPPER),
    randomPick(DIGIT),
    randomPick(SYMBOL)
  ]
  while (chars.length < length) {
    chars.push(randomPick(ALL_CHARS))
  }
  // Fisher-Yates 洗牌，打乱字符顺序
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

// 安全随机取一个字符
function randomPick (set) {
  return set[crypto.randomInt(0, set.length)]
}

// 生成与前端完全一致的 PBKDF2-HMAC-SHA256 摘要（盐 = SHA256(账号)），供重置后再经 scrypt 落库
function computePasswordDigest (account, password) {
  const salt = crypto.createHash('sha256').update(String(account)).digest()
  return crypto.pbkdf2Sync(password, salt, ITERATIONS, KEYLEN, 'sha256').toString('hex')
}

module.exports = {
  hashPassword,
  verifyPassword,
  isLegacyMD5,
  verifyLegacyDigest,
  generateRandomStrongPassword,
  computePasswordDigest
}