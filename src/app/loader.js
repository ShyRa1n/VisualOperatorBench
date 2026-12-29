'use strict'

// The page shell is intentionally kept in index.html. This loader waits until
// the browser has painted that shell, then loads the data and runtime layers
// without making a 30 MiB curve file part of the HTML parser's critical path.
const BOOT_VERSION='20261229a'

function loadScript(src){
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script')
    script.src=src
    script.async=false
    script.onload=resolve
    script.onerror=()=>reject(Error('脚本加载失败 · '+src))
    document.body.append(script)
  })
}

async function loadScripts(sources){
  for(const src of sources)await loadScript(src)
}

function setBootStatus(text){
  const node=document.getElementById('engine')
  if(node)node.textContent=text
}

async function boot(){
  setBootStatus('正在加载工作台…')
  try{
    await loadScripts(['vega.min.js','vega-lite.min.js'])

    const curvePromise=loadScript('data/curves.js?v='+BOOT_VERSION)
    const runtimePromise=loadScripts([
      'src/ui/chart.js',
      'src/domain/plot-data.js',
      'data/meta.js',
      'data/config.js',
      'data/paths.js',
      'src/core/models.js',
      'src/core/cannbench.js',
      'src/core/modeling.js',
      'src/core/vector.js',
      'data/dsv41.js',
      'src/core/dsv41-metrics.js',
      'src/core/segments.js',
      'data/scenarios.js',
      'src/domain/scenarios.js',
      'src/core/axes.js',
      'src/core/utilization.js',
      'src/domain/semantics.js',
      'src/domain/library.js',
      'src/core/metric-coverage.js',
      'src/ui/device-panel.js',
      'src/domain/a5-models.js',
      'src/domain/a5-scenes.js',
      'src/data/a5-repository.js',
      'src/ui/a5.js?v='+BOOT_VERSION,
      'src/ui/a5-heat.js',
      'data/shape-catalog.js?v='+BOOT_VERSION,
      'src/ui/shape-source.js?v='+BOOT_VERSION,
      'src/ui/rsi-overlay.js',
      'data/timing-flags.js',
      'src/ui/timing-review.js'
    ])

    await Promise.all([curvePromise,runtimePromise])
    await loadScripts(['src/ui/workbench.js?v='+BOOT_VERSION,'src/ui/heat.js'])
    setBootStatus('')
  }catch(error){
    console.error(error)
    setBootStatus('工作台加载失败')
    const status=document.getElementById('status')
    if(status){
      status.hidden=false
      status.textContent=error.message||'工作台加载失败'
    }
  }
}

if(document.readyState==='loading'){
  document.addEventListener('DOMContentLoaded',()=>requestAnimationFrame(boot),{once:true})
}else{
  requestAnimationFrame(boot)
}
