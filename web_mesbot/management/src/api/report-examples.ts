import { request } from '@/utils/request'
import type { HealthStatus } from './datasource'

const endpoint = '/mes/reports'

export interface TableSelection {
  names: string[]
  exclude: boolean
  rules: { op: string; text: string }[]
}

export const reportExamplesApi = {
  tableOptions: (params: URLSearchParams) => {
    params.set('with_counts', 'true')
    return request.get<{ name: string; count: number }[]>(`${endpoint}/tables`, { params })
  },
  getList: (page: number, size: number, params: URLSearchParams) =>
    request.get(`${endpoint}/page/${page}/${size}`, { params }),
  updateEmbedded: (report: object) => request.put(endpoint, report),
  deleteEmbedded: (ids: string[]) => request.delete(endpoint, { data: ids }),
  enable: (id: string, enabled: boolean) => request.get(`${endpoint}/${id}/enable/${enabled}`),
  checkDependencies: (id: string) => request.post<HealthStatus & {
    checked_at?: string
    issues: { table: string; code: string; part: string }[]
  }>(`${endpoint}/${id}/checkDependencies`),
  checkFilteredDependencies: (params: URLSearchParams) =>
    request.post<{ count: number }>(`${endpoint}/checkDependencies`, null, { params }),
  export2Excel: (params: URLSearchParams) =>
    request.download(`${endpoint}/export`, { params, requestOptions: { customError: true } }),
}
