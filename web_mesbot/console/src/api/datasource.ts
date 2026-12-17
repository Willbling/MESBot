import { request } from '@/utils/request'

export interface HealthStatus {
  status: 'normal' | 'abnormal' | 'pending'
  code: string
}

export interface StructureStatus {
  checked_at?: string
  tables: Record<string, HealthStatus & { fields: Record<string, HealthStatus> }>
}

export interface RemarkTable {
  name: string
  row: number
  comment: string
  fields: Record<string, string>
}
export const datasourceApi = {
  defaultDatasource: () => request.get('/mes/datasource/default') as Promise<string | null>,
  setDefaultDatasource: (id: string) =>
    request.put(`/mes/datasource/${id}/default`) as Promise<string>,
  structureStatus: (id: number | string) =>
    request.get(`/mes/datasource/${id}/structureStatus`) as Promise<StructureStatus>,
  inspectStructure: (id: number | string, tableId?: number | string, catalogueOnly = false) =>
    request.post(`/mes/datasource/${id}/structureStatus`, null, {
      params: { table_id: tableId, catalogue_only: catalogueOnly },
    }) as Promise<StructureStatus>,
  previewRemarks: (file: File) => request.upload<RemarkTable[]>('/mes/datasource/previewRemarkWorkbook', file),
  check: (data: any) => request.post('/datasource/check', data),
  check_by_id: (id: any) => request.get(`/datasource/check/${id}`),
  relationGet: (id: any) => request.post(`/table_relation/get/${id}`),
  relationSave: (dsId: any, data: any) => request.post(`/table_relation/save/${dsId}`, data),
  add: (data: any) => request.post('/datasource/add', data),
  importToDb: (data: any) => request.post('/datasource/importToDb', data),
  list: (activeOnly = false) =>
    request.get('/datasource/list', activeOnly ? { params: { active_only: true } } : undefined),
  setEnabled: (id: string, enabled: boolean) =>
    request.patch(`/datasource/${id}/enabled`, { enabled }),
  update: (data: any) => request.post('/datasource/update', data),
  delete: (id: number, name: string) => request.post(`/datasource/delete/${id}/${name}`),
  getTables: (id: number) => request.post(`/datasource/getTables/${id}`),
  getTablesByConf: (data: any) => request.post('/datasource/getTablesByConf', data),
  getFields: (id: number, table_name: string) =>
    request.post(`/datasource/getFields/${id}/${table_name}`),
  execSql: (id: number | string, sql: string) =>
    request.post(`/datasource/execSql/${id}`, { sql: sql }),
  chooseTables: (id: number, data: any) => request.post(`/datasource/chooseTables/${id}`, data),
  tableList: (id: number) => request.post(`/datasource/tableList/${id}`),
  deleteTable: (dsId: string | number, tableId: string | number) =>
    request.delete(`/mes/datasource/${dsId}/tables/${tableId}`),
  fieldList: (ds_id: number, id: number, data = { fieldName: '' }) =>
    request.post(`/datasource/fieldList/${ds_id}/${id}`, data),
  previewPage: (id: number | string, table: { id: number | string }, page: number, page_size: number, count_only = false) =>
    request.post(`/datasource/previewData/${id}`, { table, page, page_size, count_only }) as Promise<{
      fields: string[]
      data: Record<string, unknown>[]
      has_more: boolean
      total: number | null
    }>,
  previewData: (id: number, data: any) => request.post(`/datasource/previewData/${id}`, data),
  saveTable: (data: any) => request.post('/datasource/editTable', data),
  saveField: (data: any) => request.post('/datasource/editField', data),
  getDs: (id: number) => request.post(`/datasource/get/${id}`),
  cancelRequests: () => request.cancelRequests(),
  getSchema: (data: any) => request.post('/datasource/getSchemaByConf', data),
  syncFields: (ds_id: number, id: number) => request.post(`/datasource/syncFields/${ds_id}/${id}`),
  exportDsSchema: (id: any) =>
    request.get(`/datasource/exportDsSchema/${id}`, {
      responseType: 'blob',
      requestOptions: { customError: true },
    }),
}
