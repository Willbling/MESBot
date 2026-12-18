import { request } from '@/utils/request'

// The workbench owns conversations. Data source actions only need a model preflight.
export const chatApi = {
  checkLLMModel: () => request.get('/system/aimodel/default', { requestOptions: { silent: true } }),
}
