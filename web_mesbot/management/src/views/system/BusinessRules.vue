<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { request } from '@/utils/request'
import ReportColumnFilter from './ReportColumnFilter.vue'
import IconOpeEdit from '@/assets/svg/icon_edit_outlined.svg'
import IconOpeDelete from '@/assets/svg/icon_delete.svg'
import { datasourceApi } from '@/api/datasource'

type Kind = 'lookup' | 'require'
type Rule = {
  kind: Kind; name: string; field: string; enabled: boolean; text?:string; keywords?:string[]
  output: string
  path: { table: string; key: string; value: string }[]
}
type Config = { version: number; rules: Rule[] }
const { t } = useI18n()
const tr = (key: string) => t('business_rules.' + key)
type Source = {id:string; name:string; type:string}
type Guide = {name:string; text:string; sources:string[]; keywords:string[]; enabled:boolean}
type Row = {name:string; kind:Kind|'prompt'; scope:string[]; enabled:boolean; index:number; description:string}
const sources = ref<Source[]>([])
const configs = ref<Record<string,Config>>({})
const prompts = ref<{version:number;rules:Guide[]}>({version:0,rules:[]})
const oracle = computed(()=>sources.value.filter(s=>s.type==='oracle'))
const kinds:Kind[] = ['lookup','require']
const busy = ref(false)
const ready = ref(false)
const notice = ref('')
const filter = ref('')
const keyword = ref('')
const enabledFilter = ref('')
const enabledOptions = computed(()=>['true','false'].map(value=>({value,label:t(value==='true'?'mes_reports.enabled':'mes_reports.disabled')})))
const sourceName = (id:string)=>sources.value.find(s=>s.id===id)?.name || ('#'+id)
const base = '/mes/reports/'
const endpoint = (id:string)=>base+encodeURIComponent(id)
const rows = computed(()=>{
  const list:Row[] = prompts.value.rules.map((p,index)=>({kind:'prompt',name:p.name,scope:p.sources,
    enabled:p.enabled,index,description:p.text}))
  for(const s of oracle.value) {
    configs.value[s.id]?.rules.forEach((r,index)=>list.push({kind:r.kind,name:r.name,scope:[s.id],
      enabled:r.enabled,index,description:(r.text || tr(r.kind+'Help'))+' · '+r.field+' → '+r.output}))
  }
  return list.filter(r=>(!enabledFilter.value || String(r.enabled)===enabledFilter.value) && (!filter.value || r.scope.includes(filter.value)) &&
    [r.name,r.description,tr(r.kind),...r.scope.map(sourceName)].join(' ').toLowerCase().includes(keyword.value.trim().toLowerCase()))
})
async function load(){
  busy.value=true
  ready.value=false
  notice.value=''
  try {
    const list:Source[] = await datasourceApi.list()
    sources.value=list.map(s=>({...s,id:String(s.id)}))
    const data=await request.get<typeof prompts.value>(base+'guidance')
    prompts.value={version:data.version,rules:data.rules.map(p=>({...p,sources:p.sources.map(String)}))}
    const pairs=await Promise.all(oracle.value.map(async s=>[s.id,await request.get<Config>(endpoint(s.id)+'/rules')] as const))
    configs.value=Object.fromEntries(pairs)
    ready.value=true
  } catch {notice.value=tr('error')}
  finally {busy.value=false}
}
onMounted(load)
const open=ref(false)
const id=ref('')
const trigger=ref('')
const rule=ref<Rule>()
const step=()=>({table:'',key:'',value:''})
const blank=(kind:Kind):Rule=>({kind,name:'',field:'',enabled:true,output:'',
  path:kind==='lookup'?[step()]:[]})
const copy=<T,>(obj:T):T=>JSON.parse(JSON.stringify(obj))
const original=ref<Row>()
const guide=ref<Guide>({name:'',text:'',enabled:true,keywords:[],sources:[]})
const targetId=computed(()=>guide.value.sources[0] || '')
const canEnforce=computed(()=>guide.value.sources.length===1 && oracle.value.some(s=>s.id===targetId.value))
function edit(row?:Row){
  if(busy.value)return
  original.value=row
  notice.value=''
  rule.value=undefined
  if(!row) guide.value={name:'',text:'',enabled:true,keywords:[],sources:filter.value?[filter.value]:[]}
  else if(row.kind==='prompt') guide.value=copy(prompts.value.rules[row.index]!)
  else {
    id.value=row.scope[0]!
    const r=copy(configs.value[id.value]!.rules[row.index]!)
    rule.value=r
    guide.value={name:r.name,text:r.text || '',enabled:r.enabled,keywords:r.keywords||[],sources:[id.value]}
  }
  trigger.value=guide.value.keywords.join(', ')
  open.value=true
}
function enforce(value:boolean){
  if(!value){rule.value=undefined;return}
  if(!canEnforce.value)return
  id.value=targetId.value
  rule.value=blank('lookup')
}
async function persist(row:Row|undefined, p:Guide|undefined, r?:Rule){
  const ds=row && row.kind!=='prompt' ? row.scope[0]! : p?.sources[0] || ''
  const shared=copy(prompts.value)
  const local=configs.value[ds] ? copy(configs.value[ds]!) : undefined
  const useShared=row?.kind==='prompt' || (!r && !!p)
  const useLocal=!!r || (!!row && row.kind!=='prompt')
  if(row?.kind==='prompt') shared.rules.splice(row.index,1)
  else if(row) local!.rules.splice(row.index,1)
  if(r) local!.rules.splice(row && row.kind!=='prompt'?row.index:local!.rules.length,0,r)
  else if(p) shared.rules.splice(row?.kind==='prompt'?row.index:shared.rules.length,0,p)
  busy.value=true
  notice.value=''
  try {
    let saved:typeof shared|undefined
    if(useLocal){
      const response=await request.put<Config & {guidance?:typeof shared}>(endpoint(ds)+'/rules',
        {...local,...(useShared?{guidance:shared}:{})})
      configs.value[ds]={version:response.version,rules:response.rules}
      saved=response.guidance
    } else saved=await request.put<typeof shared>(base+'guidance',shared)
    if(saved)prompts.value={version:saved.version,rules:saved.rules.map(g=>({...g,sources:g.sources.map(String)}))}
    open.value=false
    notice.value=tr('saved')
  } catch {notice.value=useLocal ? tr('error') : tr('promptError')}
  finally {busy.value=false}
}
function save(){
  const p=copy(guide.value)
  p.keywords=trigger.value.split(/[,，]/).map(k=>k.trim()).filter(Boolean)
  const r=rule.value ? {...copy(rule.value),name:p.name,text:p.text,keywords:p.keywords,enabled:p.enabled} : undefined
  void persist(original.value,p,r)
}
function quick(row:Row,remove=false){
  if(busy.value || (remove && !window.confirm(tr('confirm')+' '+row.name)))return
  if(remove) return void persist(row,undefined)
  if(row.kind==='prompt'){
    const p=copy(prompts.value.rules[row.index]!)
    p.enabled=!p.enabled
    return void persist(row,p)
  }
  const r=copy(configs.value[row.scope[0]!]!.rules[row.index]!)
  r.enabled=!r.enabled
  void persist(row,undefined,r)
}
</script>
<template>
  <main class="business-rules" v-loading="busy && !open">
    <header>
      <h2>{{ tr('title') }}</h2>
      <el-button secondary :disabled="busy" @click="load">{{ tr('reload') }}</el-button>
      <el-button type="primary" :disabled="!ready" @click="edit()">{{ tr('add') }}</el-button>
    </header>
    <p>{{ tr('intro') }}</p>
    <div class="filters">
      <el-input v-model="keyword" clearable :placeholder="tr('search')" />
      <el-select v-model="filter" clearable filterable :placeholder="tr('all')">
        <el-option v-for="s in sources" :key="s.id" :value="s.id" :label="s.name"/>
      </el-select>
      <span>{{ rows.length }} {{ tr('count') }}</span>
    </div>
    <p v-if="notice && !open" role="status">{{ notice }}</p>
    <el-table v-if="ready" style="min-height:200px;flex:1" :data="rows" :empty-text="tr('empty')" height="100%">
      <el-table-column :label="tr('label')" min-width="180">
        <template #default="{row}"><strong>{{ row.name }}</strong><p>{{ row.description }}</p></template>
      </el-table-column>
      <el-table-column :label="tr('type')" width="160">
        <template #default="{row}"><el-tag :type="row.kind==='prompt'?'primary':'info'">{{ tr(row.kind) }}</el-tag></template>
      </el-table-column>
      <el-table-column :label="tr('scope')" min-width="160">
        <template #default="{row}">{{ row.scope.map(sourceName).join('、') }}</template>
      </el-table-column>
      <el-table-column :label="t('ds.status')" width="100">
        <template #header>
          <ReportColumnFilter v-model="enabledFilter" :label="t('ds.status')" :filter-label="t('mes_reports.filter_enabled')"
            :all-label="t('mes_reports.all_statuses')" :options="enabledOptions"/>
        </template>
        <template #default="{row}">
          <el-switch data-mes-write size="small" :aria-label="t('ds.status')+' '+row.name" :model-value="row.enabled"
            :disabled="busy" @change="quick(row)"/>
        </template>
      </el-table-column>
      <el-table-column fixed="right" width="86" :label="t('ds.actions')">
        <template #default="{row}">
          <div class="field-comment">
            <el-tooltip :content="t('datasource.edit')" placement="top">
              <el-icon class="action-btn" size="16" role="button" tabindex="0" :aria-label="t('datasource.edit')" @keydown.enter.stop="edit(row)" @click.stop="edit(row)"><IconOpeEdit/></el-icon>
            </el-tooltip>
            <el-tooltip :content="t('dashboard.delete')" placement="top">
              <el-icon class="action-btn" size="16" role="button" tabindex="0" :aria-label="t('dashboard.delete')" data-mes-write @keydown.enter.stop="quick(row,true)" @click.stop="quick(row,true)"><IconOpeDelete/></el-icon>
            </el-tooltip>
          </div>
        </template>
      </el-table-column>
    </el-table>
    <el-dialog v-model="open" width="min(840px,94%)" top="5vh" :title="original?tr('edit'):tr('add')" :close-on-click-modal="false" destroy-on-close>
      <fieldset :disabled="busy">
        <div class="row">
          <label>{{ tr('label') }}<el-input v-model.trim="guide.name" maxlength="64" :placeholder="tr('sampleName')"/></label>
          <el-checkbox v-model="guide.enabled">{{ tr('enabled') }}</el-checkbox>
        </div>
        <label>{{ tr('scope') }}
          <el-select v-model="guide.sources" multiple filterable :disabled="!!rule" :placeholder="tr('pick')">
            <el-option v-for="s in sources" :key="s.id" :value="s.id" :label="s.name"/>
          </el-select>
        </label>
        <label>{{ tr('trigger') }}<el-input v-model="trigger" :placeholder="tr('match')"/></label>
        <label>{{ tr('content') }}<el-input v-model.trim="guide.text" type="textarea" :rows="3" maxlength="600" show-word-limit :placeholder="tr('sample')"/></label>
        <p>{{ tr('hint') }}</p>
        <div class="advanced">
          <el-switch :model-value="!!rule" :aria-label="tr('advanced')" :disabled="busy || (!rule && !canEnforce)"
            @change="(val:any)=>enforce(!!val)"/>
          <strong>{{ tr('advanced') }}</strong>
        </div>
        <p>{{ tr('single') }}</p>
        <template v-if="rule">
          <div class="choices">
            <button v-for="kind in kinds" :key="kind" type="button" :aria-pressed="rule.kind===kind"
              @click="rule.kind!==kind && (rule=blank(kind))">
              <strong>{{ tr(kind) }}</strong><span>{{ tr(kind+'Help') }}</span>
            </button>
          </div>
          <div class="sample"><strong>{{ tr('example') }}</strong> {{ tr(rule.kind+'Sample') }}</div>
          <div class="row">
          <label>{{ tr('field') }}<input v-model.trim="rule.field"></label>
          <label>{{ tr('output') }}<input v-model.trim="rule.output"></label>
        </div>
        <template v-if="rule.kind==='lookup'">
          <div v-for="(p,j) in rule.path" :key="j" class="row">
            <label>{{ tr('table') }}<input v-model.trim="p.table"></label>
            <label>{{ tr('key') }}<input v-model.trim="p.key"></label>
            <label>{{ tr('value') }}<input v-model.trim="p.value"></label>
            <button v-if="rule.path.length>1" @click="rule.path.splice(j,1)">−</button>
          </div>
          <button v-if="rule.path.length<4" @click="rule.path.push(step())">+ {{ tr('step') }}</button>
        </template>
        <p v-if="rule.kind==='lookup'">{{ tr('help') }}</p>
        </template>
      </fieldset>
      <p v-if="notice && open" role="status">{{ notice }}</p>
      <template #footer>
        <el-button :disabled="busy" @click="open=false">{{ tr('cancel') }}</el-button>
        <el-button type="primary" :loading="busy" :disabled="!guide.name || !guide.sources.length || (!rule && !guide.text)" @click="save()">{{ tr('save') }}</el-button>
      </template>
    </el-dialog>
  </main>
</template>
<style scoped>
.business-rules {height:100%;overflow:auto;display:flex;flex-direction:column;padding:24px;box-sizing:border-box;background:white;color:var(--ed-text-color-primary);font-size:14px}
.field-comment,.advanced {display:flex;align-items:center;gap:12px}
.action-btn {cursor:pointer;color:var(--ed-text-color-secondary)}
.action-btn:hover {color:var(--ed-color-primary)}
.advanced {border-top:1px solid var(--ed-border-color);padding-top:12px}
.choices {display:grid;grid-template-columns:repeat(auto-fit,minmax(245px,1fr));gap:8px}
fieldset .choices button {background:white;border:1px solid var(--ed-border-color);color:inherit;text-align:left;padding:10px;line-height:1.5}
.choices span {display:block;color:var(--ed-text-color-secondary)}
fieldset .choices [aria-pressed=true] {background:#edf9f6;border-color:var(--ed-color-primary)}
.sample {background:var(--ed-fill-color-light);padding:12px;border-radius:6px;line-height:1.6;overflow-wrap:anywhere}
header,.filters,.row {display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header .ed-button+.ed-button{margin:0}
h2 {font-size:20px;margin:0 auto 0 0}
.filters{margin:8px 0 16px;color:var(--ed-text-color-secondary)}
.filters .ed-input,.filters .ed-select{width:min(300px,42%)}
fieldset {border:0;min-width:0;padding:0;margin:0;display:grid;gap:12px}
p {line-height:1.6;color:var(--ed-text-color-secondary);margin:6px 0;overflow-wrap:anywhere}
[role=status] {color:var(--ed-color-primary);font-weight:600}
.row {align-items:end}
label {display:grid;gap:6px;min-width:130px;flex:1}
input:not([type=checkbox]),select {width:100%;box-sizing:border-box;height:34px;border:1px solid #ccd6e3;border-radius:6px;padding:0 9px;color:inherit;background:#fff}
fieldset button {padding:7px 10px;cursor:pointer;background:#eef4ff;color:#27598e;border:0;border-radius:6px}
</style>
