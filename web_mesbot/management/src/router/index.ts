import { createRouter, createWebHashHistory } from 'vue-router'
import { watchRouter } from './watch'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/ds/index', component: () => import('@/views/ds/Datasource.vue') },
    { path: '/set/member', component: () => import('@/views/system/member/index.vue') },
    { path: '/set/rules', component: () => import('@/views/system/BusinessRules.vue') },
    { path: '/set/reports', component: () => import('@/views/system/ReportExamples.vue') },
    { path: '/set/professional', component: () => import('@/views/system/professional/index.vue') },
    { path: '/set/training', component: () => import('@/views/system/training/index.vue') },
    { path: '/system/user', component: () => import('@/views/system/user/User.vue') },
    { path: '/system/model', component: () => import('@/views/system/model/Model.vue') },
    { path: '/system/workspace', component: () => import('@/views/system/workspace/index.vue') },
    { path: '/system/setting/parameter', component: () => import('@/views/system/parameter/index.vue') },
  ],
})
watchRouter(router)
export default router
