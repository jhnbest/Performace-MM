const crypto = require('crypto')
const $sql = require('../sql/sqlMap')
const moment = require('moment')
const $http = require('../sql/http')
const $time = require('../utils/time')
const jwt = require('jwt-simple')
const $common = require('../utils/common')
const weakPassword = require('../utils/weakPassword')
const $pass = require('../utils/passwordHash')
const secret = require('../config/secret')
const changePasswordLimiter = require('../utils/changePasswordLimiter')

// function formatData(rows) {
//   return rows.map(row => {
//     if(row.create_time) {
//       row.create_time = $time.formatTime(row.create_time)
//     }
//     if(row.update_time) {
//       row.update_time = $time.formatTime(row.update_time)
//     }
//     let type = row.type
//     if(type){
//       switch(type) {
//         case 1:
//           row.role = '管理员'
//           break
//         case 2:
//           row.role = '普通用户'
//           break
//       }
//     }
//     let role = row.role
//     if (role) {
//       switch (role) {
//         case 1:
//           row.role = '管理员'
//           break
//         case 2:
//           row.role = '组长'
//           break
//         case 3:
//           row.role = '普通成员'
//           break
//       }
//     }
//     let dept = row.dept
//     if (dept) {
//       switch (dept) {
//         case 1:
//           row.dept = '通信工程处'
//       }
//     }
//     row.groupID = row.groupName
//     if (row.groupName) {
//       switch (row.groupName) {
//         case 1:
//           row.groupName = '管理组'
//           break
//         case 2:
//           row.groupName = '多媒体应用组'
//           break
//         case 3:
//           row.groupName = '数字物联组'
//           break
//         case 4:
//           row.groupName = '综合业务组'
//           break
//         case 5:
//           row.groupName = '通信组'
//           break
//       }
//     }
//     return Object.assign({}, row)
//   })
// }

const user = {
  /* 用户登录 start */
  login (req, res) {
    let params = req.body
    let name = params.name
    let password = params.password
    let sql = $sql.user.login // 按账号查询（移除密码条件，改为取回哈希后在内存校验）
    let arrayParams = [name]
    $common.RCPDDatabase(sql, arrayParams).then(result => {
      if (!result.length) {
        return $http.writeJson(res, {code: 2, message:'账号不存在'})
      }
      let userRow = result[0]
      let stored = userRow.password
      if ($pass.isLegacyMD5(stored)) {
        // 存量无盐 MD5 账号：客户端需发一次旧 md5 摘要做兼容校验，校验通过后无缝升级
        if (!params.legacyPassword) {
          // code 6 仅用于前端触发静默重试（补发旧格式摘要），不暴露给用户，避免产生误导性提示
          return $http.writeJson(res, {code: 6, message: ''})
        }
        if (!$pass.verifyLegacyDigest(params.legacyPassword, stored)) {
          return $http.writeJson(res, {code: 2, message:'用户或密码不正确'})
        }
        // 旧格式校验通过 → 用本次携带的新强摘要原地升级为 scrypt，后续登录走强路径
        try {
          let newHash = $pass.hashPassword(password)
          $http.connPool($sql.user.rehashPassword, [newHash, name], () => {})
        } catch (e) {
          console.log('密码升级写入失败：', e)
        }
      } else {
        // 新版 scrypt：校验客户端 PBKDF2 强摘要
        if (!$pass.verifyPassword(password, stored)) {
          return $http.writeJson(res, {code: 2, message:'用户或密码不正确'})
        }
      }
      let resultData = {}
      if (weakPassword.isWeakPassword(password)) {
        resultData.code = 3
        resultData.msg = '密码为弱密码，请修改后登录'
        resultData.data = { name: name }
        return $http.writeJson(res, resultData)
      }
      resultData.code = 1
      let data = $common.formatData(result)
      //data.create_time = $time.formatTime(data.create_time)
      //if(data.type > 1) data.role = '普通用户'
      //data.role = '管理员'
      delete data[0].password
      /**设置token 1天后过期**/
      let expires = moment().add(1, 'days').valueOf()
      let token = jwt.encode({
        iss: data[0].id,
        exp: expires,
      }, secret.jwtSecret)
      data[0].token = token
      resultData.data = data[0]
      resultData.msg = '登录成功'
      return $http.writeJson(res, resultData)
    }).catch(err => {
      return $http.writeJson(res, {code:-2, message:'登录失败',errMsg: err})
    })
  },
  /* 用户登录 end */

  /* 用户登出 start */
  logout (req, res) {
    let params = req.body
    $http.userVerify(req, res, () => {
      let expires = moment().add(100, 'milliseconds').valueOf()
      let token = jwt.encode({
        iss: params.userId,
        exp: expires,
      }, secret.jwtSecret)
      resultData = {
        code: 1,
        message: '退出登录成功'
      }
      return $http.writeJson(res, resultData)
    })
  },
  /* 用户登出 end */

  /*添加用户 start*/
  add (req, res) {
    let params = req.body
    $http.userVerify(req, res, () => {
      let curTime = $time.formatTime()
      let name = params.name
      let email = params.email
      let create_time = curTime
      let update_time = curTime
      if(!name || !params.password) $http.writeJson(res, {code: 2, message:'参数有误'})
      else {
        let password = $pass.hashPassword(params.password)
        let sql = $sql.user.add
        let arrayParams = [name, password, email, create_time, update_time]
        $http.connPool(sql, arrayParams, (err, result) => {
          if(err) return $http.writeJson(res, {code:-2, message:'失败',errMsg: err})
          if(result.affectedRows != 1) return $http.writeJson(res, {code: 2, message:'添加失败'})
          return $http.writeJson(res, {code: 1, message: '添加用户成功'})
        })
      }
    })
  },
  /*添加用户 end*/

  /*更新用户信息 start*/
  updateInfo (req, res) {
    let params = req.body
    $http.userVerify(req, res, () => {
      let curTime = $time.formatTime()
      let id = params.id
      let name = params.name
      let email = params.email
      let update_time = curTime
      if(!id || !name || !params.password) {$http.writeJson(res, {code: 2, message:'参数有误'})}
      else {
        let password = $pass.hashPassword(params.password)
        let sql = $sql.user.updateInfo
        let arrayParams = [name, password, email, update_time, id]
        $http.connPool(sql, arrayParams, (err, result) => {
          if(err) return $http.writeJson(res, {code:-2, message:'失败',errMsg: err})
          if(result.affectedRows != 1) return $http.writeJson(res, {code: 2, message:'更新失败'})
          return $http.writeJson(res, {code: 1, data: result, message: '更新用户成功'})
        })
      }
    })
  },
  /*更新用户信息 end*/

  /*更新用户状态 start*/
  updateState (req, res) {
    let params = req.body
    $http.userVerify(req, res, () => {
      let curTime = $time.formatTime()
      let id = params.id
      let state = !params.state ? '0' : params.state
      let update_time = curTime
      if(!id) {
        $http.writeJson(res, {code: 2, message:'参数有误'})
      } else {
        let sql = $sql.user.updateState
        let arrayParams = [state, update_time, id]
        $http.connPool(sql, arrayParams, (err, result) => {
          if(err) return $http.writeJson(res, {code:-2, message:'失败',errMsg: err})
          if(result.affectedRows != 1) return $http.writeJson(res, {code: 2, message:'更新用户状态失败'})
          return $http.writeJson(res, {code: 1, message: '更新用户状态成功'})
        })
      }
    })
  },
  /*更新用户状态 end*/

  /*获取用户列表 start*/
  list (req, res) {
    let params = req.body
    $http.userVerify(req, res, () => {
      let sqlSelectTotal = $sql.user.selectTotal
      let sqlSelectList= $sql.user.selectList
      let userId = params.userId
      let userType = params.userType
      let searchId = params.searchId
      let searchName = params.searchName
      let searchEmail = params.searchEmail
      let pageNum = params.pageNum
      let pageSize = !params.pageSize ? 10 : params.pageSize

      if(!pageNum) {
        $http.writeJson(res, {code: 2, message:'参数有误'})
      } else {
        // 分页查询入参 start
        let limitFirst = (pageNum-1)*pageSize;
        let limitLast = pageSize;
        // 分页查询入参 end
        if(userType!=1){
          sqlSelectTotal += " and id = "+userId
          sqlSelectList += " and id = "+userId
        }else{
          if(searchId) {
            sqlSelectTotal += " and id = "+searchId
            sqlSelectList += " and id = "+searchId
          }
        }

        if(searchName){
          sqlSelectTotal += " and name like '%"+searchName+"%'"
          sqlSelectList += " and name like '%"+searchName+"%'"
        }

        if(searchEmail){
          sqlSelectTotal += " and email like '%"+searchEmail+"%'"
          sqlSelectList += " and email like '%"+searchEmail+"%'"
        }
        let sql= sqlSelectTotal + '; ' + sqlSelectList
        sql += " order by id desc limit ?,?"; // id倒序排
        let arrayParams = [limitFirst, limitLast]

        $http.connPool(sql, arrayParams, (err, result) => {
          if(err) {
            return $http.writeJson(res, {code:-2, message:'失败'})
          }else{
            let resultData = {}
            resultData.totalCount = result[0][0]['totalCount']
            resultData.list = $common.formatData(result[1])
            return $http.writeJson(res, {code: 1, data: resultData, message: '获取用户列表成功'})
          }
        })
      }
    })
  },
  /*获取用户列表 end*/
  listTest (req, res) {
    let params = req.body
    $http.userVerify(req, res, () => {
      let sqlSelectTotal = $sql.user.selectTotal1
      let sqlSelectList= $sql.user.selectList1
      let userId = params.userId
      let userType = params.userType
      let searchName = params.searchName
      let searchRole = params.searchRole
      let pageNum = params.pageNum
      let pageSize = !params.pageSize ? 10 : params.pageSize

      if(!pageNum) {
        $http.writeJson(res, {code: 2, message:'参数有误'})
      } else {
        // 分页查询入参 start
        let limitFirst = (pageNum - 1) * pageSize;
        let limitLast = pageSize;
        // 分页查询入参 end

        if (searchName) {
          sqlSelectTotal += " and name like '%"+searchName+"%'"
          sqlSelectList += " and name like '%"+searchName+"%'"
        }
        /*if (searchRole) {
          sqlSelectTotal += " and name like '%"+searchName+"%'"
          sqlSelectList += " and name like '%"+searchName+"%'"
        }*/

        let sql= sqlSelectTotal + '; ' + sqlSelectList
        let arrayParams = [limitFirst, limitLast]

        $http.connPool(sql, arrayParams, (err, result) => {
          if(err) {
            return $http.writeJson(res, {code:-2, message:'失败'})
          }else{
            let resultData = {}
            resultData.totalCount = result[0][0]['totalCount']
            resultData.list = $common.formatData(result[1])
            return $http.writeJson(res, {code: 1, data: resultData, message: '获取用户列表成功'})
          }
        })
      }
    })
  },
  // **获取用户列表
  getUsersList (req, res) {
    let sendData = req.body
    let sql = sendData.groupID === 0 ? $sql.user.selectUsersList1 : $sql.user.selectUsersList2
    let arrayParams = sendData.groupID === 0 ? [] : [sendData.groupID]
    $http.userVerify(req, res, () => {
      $http.connPool(sql, arrayParams, (err, result) => {
        if(err) {
          return $http.writeJson(res, {code:-2, message:'失败'})
        } else {
          let resultData = {}
          resultData.list = $common.formatData(result)
          return $http.writeJson(res, {code: 1, data: resultData, message: '获取用户信息成功'})
        }
      })
    })
  },
  /* 获取组员名称 */
  getGroupUserName (req, res) {
    $http.userVerify(req, res, () => {
      let data = req.body
      let sql = $sql.user.getGroupUserName
      if (data.role === '管理员') {
        sql = $sql.user.getAllUserName
      }
      let arrayParams = [data.groupName]
      $http.connPool(sql, arrayParams, (err, result) => {
        if (err) {
          return $http.writeJson(res, {code: -2, message: '失败'})
        } else {
          result = $common.formatData(result)
          return $http.writeJson(res, {code: 1, data: result, message: '获取组员信息成功'})
        }
      })
    })
  },
  /* 旧密码认证（含失败限流，防暴力猜解） */
  oldPasswordAuth (req, res) {
    let data = req.body
    let account = data.account
    // 参数完整性校验
    if (!account || !data.oldPassword) {
      return $http.writeJson(res, {code: -1, message: '参数不完整'})
    }
    // 失败限流：连续失败达阈值后锁定一段时间
    if (changePasswordLimiter.isLocked(account)) {
      return $http.writeJson(res, {code: 5, message: '尝试次数过多，账号已被锁定，请15分钟后再试'})
    }
    let sql = $sql.user.oldPasswordAuth
    let arrayParams = [account]
    $http.connPool(sql, arrayParams, (err, result) => {
      if (err) {
        return $http.writeJson(res, {code: -2, message: '失败'})
      }
      result = $common.formatData(result)
      // 账号存在且旧密码通过 scrypt 校验
      if (result.length && $pass.verifyPassword(data.oldPassword, result[0].password)) {
        // 校验成功清除失败记录
        changePasswordLimiter.reset(account)
        return $http.writeJson(res, {code: 1, message: '旧密码正确'})
      } else {
        // 账号不存在或旧密码错误（不区分，防账号枚举），记录一次失败
        changePasswordLimiter.recordFail(account)
        return $http.writeJson(res, {code: -1, message: '旧密码错误'})
      }
    })
  },
  /* 更新密码：必须同时校验旧密码，防止无鉴权直接改任意账号密码 */
  updateNewPassword (req, res) {
    let data = req.body
    let account = data.account
    let oldPassword = data.oldPassword
    let newPassword = data.newPassword
    // 参数完整性校验
    if (!account || !oldPassword || !newPassword) {
      return $http.writeJson(res, {code: -1, message: '参数不完整'})
    }
    // 失败限流：连续失败达阈值后锁定一段时间，防暴力猜解旧密码
    if (changePasswordLimiter.isLocked(account)) {
      return $http.writeJson(res, {code: 5, message: '尝试次数过多，账号已被锁定，请15分钟后再试'})
    }
    // 新密码弱密码校验
    if (weakPassword.isWeakPassword(newPassword)) {
      return $http.writeJson(res, {code: 4, message: '新密码在弱密码库中，请使用更复杂的密码'})
    }
    let sql = $sql.user.updateNewPassword
    // 先校验旧密码（scrypt 兼容），再改密，防止无鉴权直接改任意账号密码
    let authSql = $sql.user.oldPasswordAuth
    $http.connPool(authSql, [account], (err, authResult) => {
      if (err) {
        return $http.writeJson(res, {code: -2, message: '修改失败'})
      }
      authResult = $common.formatData(authResult)
      if (!authResult.length || !$pass.verifyPassword(oldPassword, authResult[0].password)) {
        // 账号不存在或旧密码错误（不区分，防账号枚举），记录一次失败
        changePasswordLimiter.recordFail(account)
        return $http.writeJson(res, {code: -1, message: '账号或旧密码错误'})
      }
      // 旧密码通过 → 写入 scrypt 强哈希
      let newHash = $pass.hashPassword(newPassword)
      $http.connPool(sql, [newHash, account], (err, result) => {
        if (err) {
          return $http.writeJson(res, {code: -2, message: '修改失败'})
        }
        // 修改成功后清除失败记录
        changePasswordLimiter.reset(account)
        return $http.writeJson(res, {code: 1, message: '修改成功'})
      })
    })
  },
  /* 管理员重置密码：仅工号 31345 可用 end */
  /* 管理员重置密码：仅工号 31345 可用 start */
  resetPassword (req, res) {
    let params = req.body
    let operatorId = params.userId
    let targetAccount = params.account
    if (!operatorId || !targetAccount) {
      return $http.writeJson(res, {code: -1, message: '参数不完整'})
    }
    $http.userVerify(req, res, () => {
      // 先校验操作者是否为允许的工号 31345（以数据库账号为准，不信任前端传入）
      $http.connPool($sql.user.selectAccountByID, [operatorId], (err, rows) => {
        if (err) {
          return $http.writeJson(res, {code: -2, message: '查询失败'})
        }
        const operator = rows.length ? rows[0] : null
        if (!operator || String(operator.account) !== '31345') {
          return $http.writeJson(res, {code: 2, message: '无权限执行该操作'})
        }
        // 校验目标账号存在
        let authSql = $sql.user.oldPasswordAuth
        $http.connPool(authSql, [targetAccount], (authErr, authRows) => {
          if (authErr) {
            return $http.writeJson(res, {code: -2, message: '重置失败'})
          }
          if (!authRows.length) {
            return $http.writeJson(res, {code: 2, message: '目标账号不存在'})
          }
          // 生成符合强密码标准的随机密码
          const plain = $pass.generateRandomStrongPassword()
          // 客户端登录使用 PBKDF2 强摘要，此处服务端按相同算法生成摘要并 scrypt 加固后落库
          const digest = $pass.computePasswordDigest(targetAccount, plain)
          const stored = $pass.hashPassword(digest)
          $http.connPool($sql.user.updateNewPassword, [stored, targetAccount], (updErr, updResult) => {
            if (updErr) {
              return $http.writeJson(res, {code: -2, message: '重置失败'})
            }
            if (updResult.affectedRows === 1) {
              // 仅向授权管理员返回新密码明文，供其转达目标员工
              return $http.writeJson(res, {code: 1, message: '重置成功', data: {
                account: targetAccount,
                newPassword: plain
              }})
            }
            return $http.writeJson(res, {code: 2, message: '重置失败（账号状态可能异常）'})
          })
        })
      })
    })
  },
  /* 管理员重置密码：仅工号 31345 可用 end */
}

module.exports = user
