<template>
  <el-dialog title="重置密码" :visible.sync="showFlag" custom-class="dialog-small" width="40%">
    <div>
      <el-form :model="formData" :rules="formRules" ref="formData" label-position="left" label-width="0px">
        <el-form-item prop="account">
          <el-input v-model="formData.account" placeholder="请输入被重置密码员工的工号" clearable></el-input>
        </el-form-item>
        <!-- 重置成功后展示随机新密码，供管理员转达目标员工 -->
        <el-form-item v-if="newPassword">
          <div class="result-box">
            <div class="result-label">已生成的随机新密码（请记录并转达给该员工）：</div>
            <div class="result-password">{{newPassword}}</div>
          </div>
        </el-form-item>
        <el-form-item class="btn-box">
          <el-button type="primary" :disabled="resetting" @click="submitReset('formData')">{{resetting?'重置中…':'重置密码'}}</el-button>
          <el-button @click="onCancel('formData')">关闭</el-button>
        </el-form-item>
      </el-form>
    </div>
  </el-dialog>
</template>

<script>
  import { urlResetPassword } from '../../config/interface'
  export default {
    name: 'ResetPassword',
    data () {
      return {
        showFlag: false,
        resetting: false,
        newPassword: null,
        formData: {
          account: null
        },
        formRules: {
          account: [
            { required: true, message: '请输入被重置密码员工的工号', trigger: 'blur' }
          ]
        }
      }
    },
    methods: {
      // 打开弹窗（重置成功后保留新密码展示，再次打开时清空）
      init () {
        this.newPassword = null
        this.formData.account = null
        if (this.$refs.formData) {
          this.$refs.formData.resetFields()
        }
        this.$nextTick(() => {
          this.showFlag = !this.showFlag
        })
      },
      // 取消/关闭
      onCancel (formName) {
        this.showFlag = false
        if (this.$refs[formName]) {
          this.$refs[formName].resetFields()
        }
        this.newPassword = null
      },
      // 执行重置
      submitReset (formName) {
        this.$refs[formName].validate(valid => {
          if (!valid) {
            return
          }
          if (this.resetting) {
            return
          }
          this.resetting = true
          let params = {
            account: this.formData.account
          }
          this.$http(urlResetPassword, params)
            .then(res => {
              if (res.code === 1) {
                this.newPassword = res.data.newPassword
                this.$common.toast('重置成功', 'success', false)
              } else if (res.code === 2) {
                this.$common.toast(res.message || '目标账号不存在或无权操作', 'error', false)
              }
            })
            .catch(() => {
              this.$common.toast('重置失败', 'error', false)
            })
            .finally(() => {
              this.resetting = false
            })
        })
      }
    }
  }
</script>

<style scoped>
  .btn-box{text-align: center;}
  .result-box{
    background: #f5f7fa;
    border: 1px solid #e4e7ed;
    border-radius: 4px;
    padding: 12px;
  }
  .result-label{font-size: 13px; color: #606266; margin-bottom: 8px;}
  .result-password{
    font-size: 18px;
    font-weight: bold;
    color: #409EFF;
    word-break: break-all;
    user-select: text;
  }
</style>