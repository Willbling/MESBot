import { request } from '@/utils/request'

const endpoint = '/mes/reports'

export const reportExamplesApi = {
  getList: (page: number, size: number, params: URLSearchParams) =>
    request.get(`${endpoint}/page/${page}/${size}`, { params }),
  updateEmbedded: (report: object) => request.put(endpoint, report),
  deleteEmbedded: (ids: string[]) => request.delete(endpoint, { data: ids }),
  enable: (id: string, enabled: boolean) => request.get(`${endpoint}/${id}/enable/${enabled}`),
  export2Excel: (params: URLSearchParams) =>
    request.download(`${endpoint}/export`, { params, requestOptions: { customError: true } }),
}
