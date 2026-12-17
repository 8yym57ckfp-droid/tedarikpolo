(function(){
  const el=id=>document.getElementById(id);
  const money=(value,currency='USDT')=>Number(value||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:currency==='TRY'?2:8})+' '+currency;
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const dayKey=date=>{const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date),part=type=>parts.find(item=>item.type===type)?.value||'';return part('year')+'-'+part('month')+'-'+part('day');};
  const fmtDate=value=>new Date(value+'T00:00:00Z').toLocaleDateString('tr-TR',{timeZone:'UTC'});
  const safePaysNet=day=>Number(day.deposit||0)-Number(day.withdrawal||0)-Number(day.commission||0)+Number(day.manualCashAdjustment||0);
  const safePaysStatus=(day,currency)=>{const net=safePaysNet(day);return net<0?'EC PAYS borçlu · '+money(Math.abs(net),currency):net>0?'EC PAYS alacaklı · '+money(net,currency):'Denk · 0,00 '+currency;};
  const startEl=el('startDate'),endEl=el('endDate'),rowsEl=el('rows'),barsEl=el('bars');
  const testRunId=new URLSearchParams(location.search).get('testRunId');
  const owner=location.pathname.includes('/owner/');
  const teamSelect=el('reportTeam'),currencySelect=el('reportCurrency');
  let teams=[],teamCurrency='USDT';
  const selectedCurrency=()=>owner?(el('reportCurrency')?.value||'USDT'):teamCurrency;
  const selectedTeamId=()=>owner?(teamSelect?.value||''):'';
  function syncTeamCurrency(){const team=teams.find(item=>String(item.id)===selectedTeamId());if(currencySelect){currencySelect.disabled=!!team;if(team)currencySelect.value=team.currency==='TRY'?'TRY':'USDT';}}
  async function loadTeamOptions(){if(!owner){try{const profile=await adminFetch('/me');teamCurrency=profile.admin?.currency==='TRY'?'TRY':'USDT';}catch(_){}return;}if(!teamSelect)return;if(testRunId){teamSelect.hidden=true;if(teamSelect.previousElementSibling)teamSelect.previousElementSibling.hidden=true;return;}try{const data=await adminFetch('/team-accounts');teams=Array.isArray(data.accounts)?data.accounts:[];const requested=new URLSearchParams(location.search).get('teamId')||'';teamSelect.innerHTML='<option value="">Tüm ekipler</option>'+teams.map(team=>`<option value="${esc(team.id)}">${esc(team.displayName||team.email||team.id)} · ${team.currency==='TRY'?'TRY':'USDT'}</option>`).join('');teamSelect.value=teams.some(team=>String(team.id)===requested)?requested:'';syncTeamCurrency();}catch(_){teamSelect.innerHTML='<option value="">Ekip listesi alınamadı</option>';teamSelect.disabled=true;}}
  let selectedDate='',latestData=null,lastChartRange='',latestTeamId='',latestCurrency='USDT',refreshRequestId=0;
  function renderTeamCashMovements(items=[]){const host=el('teamCashMovements');if(!host)return;host.innerHTML=items.length?items.map(item=>{const value=Number(item.amount||0),currency=item.currency==='TRY'?'TRY':'USDT',sign=value>0?'+':'−',date=item.createdAt?new Date(item.createdAt).toLocaleString('tr-TR',{dateStyle:'short',timeStyle:'short'}):'—';return `<article class="team-cash-movement"><span class="team-cash-movement-sign ${value>0?'is-positive':'is-negative'}">${sign}</span><div class="team-cash-movement-copy"><b>${money(Math.abs(value),currency)}</b><small>Yönetici notu: ${esc(item.reason||'Açıklama yok')} · ${esc(date)}</small>${Number(item.commissionAmount||0)>0?`<small>Komisyon (%${Number(item.commissionPercent||0).toLocaleString('tr-TR')}): −${money(Number(item.commissionAmount),currency)}</small>`:''}</div></article>`;}).join(''):'<div class="empty-row">Henüz yönetici kasa hareketi yok.</div>';}
  async function refreshTeamCashMovements(){if(owner)return;try{const data=await adminFetch('/team/cash-adjustments');renderTeamCashMovements(Array.isArray(data.adjustments)?data.adjustments:[]);}catch(_){renderTeamCashMovements([]);}}

  function render(data){
    const sourceDays=Array.isArray(data.days)?data.days:[],daysByDate=new Map(sourceDays.map(day=>[day.date,day]));
    const start=Date.parse(`${data.startDate}T00:00:00.000Z`),end=Date.parse(`${data.endDate}T00:00:00.000Z`);
    const days=Number.isFinite(start)&&Number.isFinite(end)&&end>=start&&end-start<=366*86400000
      ?Array.from({length:Math.floor((end-start)/86400000)+1},(_,index)=>{const date=new Date(start+index*86400000).toISOString().slice(0,10);return daysByDate.get(date)||{date,deposit:0,withdrawal:0,commission:0,cash:0,receivable:0,count:0,approvedCount:0,pendingCount:0,rejectedCount:0,depositCount:0};})
      :sourceDays;
    const selected=days.find(day=>day.date===selectedDate)||days[days.length-1]||null;
    selectedDate=selected?.date||'';
    const day=selected||{date:'',deposit:0,withdrawal:0,commission:0,cash:0,receivable:0,count:0,depositCount:0};
    const currency=selectedCurrency();
    el('dep').textContent=money(day.deposit,currency);el('wd').textContent=money(day.withdrawal,currency);
    el('commission').textContent=data.commissionEnabled?money(day.commission,currency):'Etkin değil';
    const cumulative=data.lifetimeSettlement?Number(data.lifetimeSettlement.receivable||0):days.reduce((sum,item)=>sum+safePaysNet(item),0);const receivableLabel=el('receivableLabel');if(receivableLabel)receivableLabel.textContent=cumulative<0?'EC PAYS borçludur':cumulative>0?'EC PAYS alacaklıdır':'EC PAYS denk';el('receivable').textContent=data.commissionEnabled?money(Math.abs(cumulative),currency):'—';const receivableNote=el('receivableNote');if(receivableNote)receivableNote.textContent=data.lifetimeSettlement?'Başlangıçtan bugüne birikmiş net durum · gün değişince sıfırlanmaz':'Seçilen dönemin birikmiş net durumu';
    el('cash').textContent=money(day.cash,currency);el('avgDeposit').textContent=money(day.depositCount?day.deposit/day.depositCount:0,currency);
    const commissionNote=el('commissionNote');if(commissionNote)commissionNote.textContent=selected?(data.commissionEnabled?`Seçilen gün: ${fmtDate(day.date)} · ekip oranına göre`:`${fmtDate(day.date)} · Komisyon modeli etkin değil.`):'Seçilen dönemde kayıt yok.';
    el('periodNote').textContent='Dönem: '+fmtDate(data.startDate)+' — '+fmtDate(data.endDate)+(selected?' · Özette gösterilen gün: '+fmtDate(selected.date):'');
    rowsEl.innerHTML=days.length?days.slice().reverse().map(item=>`<tr><td><button type="button" class="recon-day-select${item.date===selectedDate?' is-selected':''}" data-day="${item.date}" aria-pressed="${item.date===selectedDate?'true':'false'}">${fmtDate(item.date)}</button></td><td class="amount-deposit">${money(item.deposit,currency)}</td><td class="amount-withdrawal">${money(item.withdrawal,currency)}</td><td class="amount-commission">${data.commissionEnabled?money(item.commission,currency):'—'}</td><td class="amount-cash">${money(item.cash,currency)}</td><td class="amount-receivable">${data.commissionEnabled?safePaysStatus(item,currency):'—'}</td><td class="amount-approved">${item.approvedCount||0}</td><td class="amount-pending">${item.pendingCount||0}</td><td class="amount-rejected">${item.rejectedCount||0}</td><td class="amount-total">${item.count}</td></tr>`).join(''):'<tr><td class="empty-row" colspan="10">Seçilen dönemde kayıt yok.</td></tr>';
    const chartDays=days,max=Math.max(1,...chartDays.flatMap(item=>[item.deposit,item.withdrawal,item.commission]));
    const rangeKey=`${data.startDate}:${data.endDate}`;
    barsEl.style.width=`${Math.max(barsEl.parentElement?.clientWidth||0,chartDays.length*52)}px`;
    barsEl.innerHTML=chartDays.length?chartDays.map(day=>{
      const height=value=>Number(value)>0?Math.max(2,Number(value)/max*190):0;
      const deposit=height(day.deposit),withdrawal=height(day.withdrawal),commission=height(day.commission);
      const zero=deposit===0&&withdrawal===0&&commission===0;
      return `<div class="bar-group${zero?' is-zero':''}" title="${fmtDate(day.date)} · yatırım ${money(day.deposit,currency)} · çekim ${money(day.withdrawal,currency)} · komisyon ${data.commissionEnabled?money(day.commission,currency):'—'}"><div class="bar-value">${money(day.deposit+day.withdrawal,currency)}</div><div class="bar-stack"><div class="bar deposit" style="height:${deposit}px"></div><div class="bar withdraw" style="height:${withdrawal}px"></div><div class="bar commission" style="height:${commission}px"></div></div><div class="bar-label">${new Date(day.date+'T00:00:00Z').toLocaleDateString('tr-TR',{day:'2-digit',month:'2-digit',timeZone:'UTC'})}</div></div>`;
    }).join(''):'<div class="empty-row">Seçilen dönemde gösterilecek gün yok.</div>';
    const chartWrap=barsEl.parentElement;
    if(chartWrap&&rangeKey!==lastChartRange){requestAnimationFrame(()=>{chartWrap.scrollLeft=chartWrap.scrollWidth;});lastChartRange=rangeKey;}
  }
  async function refresh(){
    let startDate=startEl.value,endDate=endEl.value;
    if(!startDate||!endDate)return;
    if(startDate>endDate){[startDate,endDate]=[endDate,startDate];startEl.value=startDate;endEl.value=endDate;}
    const requestId=++refreshRequestId,requestTeamId=selectedTeamId(),requestCurrency=selectedCurrency(),params=new URLSearchParams({startDate,endDate}),exportButton=el('exportReconciliation');if(exportButton)exportButton.disabled=true;if(testRunId)params.set('testRunId',testRunId);if(owner&&!testRunId){params.set('currency',requestCurrency);if(requestTeamId)params.set('teamId',requestTeamId);}
    try{const data=await adminFetch('/finance/reconciliation?'+params.toString());if(requestId!==refreshRequestId)return;latestData=data;latestTeamId=requestTeamId;latestCurrency=requestCurrency;if(exportButton)exportButton.disabled=false;render(latestData);}
    catch(_){if(requestId===refreshRequestId){latestData=null;if(exportButton)exportButton.disabled=true;rowsEl.innerHTML='<tr><td class="empty-row" colspan="10">Mutabakat verileri alınamadı.</td></tr>';}}
  }
  function csvCell(value){let text=String(value??'');if(/^[=+\-@]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';}
  function downloadReconciliation(){
    if(!owner||!latestData)return;
    const data=latestData,rows=Array.isArray(data.days)?data.days:[],currency=latestCurrency,team=teams.find(item=>String(item.id)===latestTeamId),teamName=team?.displayName||team?.email||'Tüm ekipler';
    const headers=['Tarih','Ekip','Para birimi','Yatırım','Çekim','Komisyon','Kasa farkı','EC PAYS net tutarı (+ alacak / − borç)','Onaylı işlem','Bekleyen işlem','Reddedilen işlem','Toplam işlem'];
    const lines=[headers,...rows.map(day=>[day.date,teamName,currency,day.deposit,day.withdrawal,data.commissionEnabled?day.commission:'',day.cash,data.commissionEnabled?day.receivable:'',day.approvedCount||0,day.pendingCount||0,day.rejectedCount||0,day.count||0])];
    const csv='\ufeff'+lines.map(row=>row.map(csvCell).join(';')).join('\r\n'),blob=new Blob([csv],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download=`ec-pays-mutabakat-${teamName.toLocaleLowerCase('tr-TR').replace(/[^a-z0-9]+/gi,'-')}-${data.startDate}-${data.endDate}.csv`;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  rowsEl.addEventListener('click',event=>{const button=event.target.closest('[data-day]');if(!button)return;selectedDate=button.dataset.day;if(latestData)render(latestData);});
  el('exportReconciliation')?.addEventListener('click',downloadReconciliation);
  function setRange(value){
    const endKey=dayKey(new Date()),end=new Date(endKey+'T00:00:00Z');
    let startKey;
    if(value==='all')startKey='2020-01-01';else{const days=value==='today'?1:Number(value),start=new Date(end.getTime()-(days-1)*86400000);startKey=start.toISOString().slice(0,10);}
    startEl.value=startKey;endEl.value=endKey;
    document.querySelectorAll('[data-range]').forEach(button=>button.classList.toggle('active',button.dataset.range===String(value)));
    refresh();
  }
  el('applyBtn').onclick=refresh;
  el('reportCurrency')?.addEventListener('change',refresh);
  teamSelect?.addEventListener('change',()=>{syncTeamCurrency();refresh();});
  document.querySelectorAll('[data-range]').forEach(button=>button.onclick=()=>setRange(button.dataset.range));
  const endKey=dayKey(new Date()),end=new Date(endKey+'T00:00:00Z');endEl.value=endKey;startEl.value=new Date(end.getTime()-89*86400000).toISOString().slice(0,10);
  (async()=>{await loadTeamOptions();await refresh();})();
  refreshTeamCashMovements();if(!owner)setInterval(refreshTeamCashMovements,30000);
})();
