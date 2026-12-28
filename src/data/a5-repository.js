'use strict'

window.VOBData=window.VOBData||{}

VOBData.readA5=async function readA5(key){
  if(window.A5_OFFLINE){
    const bytes=Uint8Array.from(atob(A5_OFFLINE[key]),c=>c.charCodeAt(0))
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
  }
  if(typeof location!=='undefined'&&location.protocol==='file:'){
    throw Error('请打开 client 中的离线分享版，或访问工作台服务')
  }
  const paths=window.VOB_DATA_PATHS||{a5:'data/a5/',version:''}
  const suffix=paths.version?'?v='+encodeURIComponent(paths.version):''
  const res=await fetch(paths.a5+encodeURIComponent(key)+'.txt'+suffix)
  if(!res.ok)throw Error('读取失败 '+res.status)
  return res.json()
}
