(function(){
  const el=id=>document.getElementById(id);
  const money=(value,currency='USDT')=>Number(value||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:currency==='TRY'?2:8})+' '+currency;
  const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const owner=location.pathname.includes('/owner/');
  const teamSelect=el('reportTeam'),currencySelect=el('reportCurrency');
  let teams=[],teamCurrency='USDT';
  let latestReportData=null,latestReportTeamId='',latestReportCurrency='USDT',reportRequestId=0;
  const selectedCurrency=()=>owner?(el('reportCurrency')?.value||'USDT'):teamCurrency;
  const selectedTeamId=()=>owner?(teamSelect?.value||''):'';
  function syncTeamCurrency(){const team=teams.find(item=>String(item.id)===selectedTeamId());if(currencySelect){currencySelect.disabled=!!team;if(team)currencySelect.value=team.currency==='TRY'?'TRY':'USDT';}}
  async function loadTeamOptions(){if(!owner){try{const profile=await adminFetch('/me');teamCurrency=profile.admin?.currency==='TRY'?'TRY':'USDT';}catch(_){}return;}if(!teamSelect)return;const query=new URLSearchParams(location.search);if(query.has('testRunId')){teamSelect.hidden=true;if(teamSelect.previousElementSibling)teamSelect.previousElementSibling.hidden=true;return;}try{const data=await adminFetch('/team-accounts');teams=Array.isArray(data.accounts)?data.accounts:[];const requested=query.get('teamId')||'';teamSelect.innerHTML='<option value="">Tüm ekipler</option>'+teams.map(team=>`<option value="${esc(team.id)}">${esc(team.email||team.id)} · ${team.currency==='TRY'?'TRY':'USDT'}</option>`).join('');teamSelect.value=teams.some(team=>String(team.id)===requested)?requested:'';syncTeamCurrency();}catch(_){teamSelect.innerHTML='<option value="">Ekip listesi alınamadı</option>';teamSelect.disabled=true;}}
  const dayKey=date=>{const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Istanbul',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date),part=type=>parts.find(item=>item.type===type)?.value||'';return part('year')+'-'+part('month')+'-'+part('day');};
  function updateChart(rows){
    const bars=el('reportBars');if(!bars)return;
    const max=Math.max(1,...rows.flatMap(day=>[day.deposit,day.withdrawal]));
    bars.innerHTML=rows.map(day=>{
      const dep=Math.max(day.deposit?2:0,day.deposit/max*190),wd=Math.max(day.withdrawal?2:0,day.withdrawal/max*190),commission=Math.max(day.commission?2:0,day.commission/max*190);
      const label=new Date(day.date+'T00:00:00Z').toLocaleDateString('tr-TR',{day:'2-digit',month:'2-digit',timeZone:'UTC'});
      return `<div class="report-bar-group" title="${label}: yatırım ${money(day.deposit,selectedCurrency())} · çekim ${money(day.withdrawal,selectedCurrency())} · komisyon ${money(day.commission,selectedCurrency())}"><div class="report-bar-stack"><i class="deposit" style="height:${dep}px"></i><i class="withdrawal" style="height:${wd}px"></i><i class="commission" style="height:${commission}px"></i></div><small>${label}</small></div>`;
    }).join('');
  }
  function updateTable(rows,commissionEnabled){
    const body=el('reportRows');if(!body)return;
    body.innerHTML=rows.length?rows.map(day=>`<tr><td>${new Date(day.date+'T00:00:00Z').toLocaleDateString('tr-TR',{timeZone:'UTC'})}</td><td class="amount-deposit">${money(day.deposit,selectedCurrency())}</td><td class="amount-withdrawal">${money(day.withdrawal,selectedCurrency())}</td><td class="amount-commission">${commissionEnabled?money(day.commission,selectedCurrency()):'—'}</td><td class="amount-cash">${money(day.cash,selectedCurrency())}</td><td>${day.approvedCount||0}</td><td>${day.pendingCount||0}</td><td>${day.rejectedCount||0}</td><td>${day.count}</td></tr>`).join(''):'<tr><td colspan="9">Seçilen dönemde kayıt yok.</td></tr>';
  }
  function csvCell(value){let text=String(value??'');if(/^[=+\-@]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';}
  function downloadReport(){
    if(!owner||!latestReportData)return;
    const data=latestReportData,rows=Array.isArray(data.days)?data.days:[],currency=latestReportCurrency,team=teams.find(item=>String(item.id)===latestReportTeamId),teamName=team?.email||'Tüm ekipler';
    const headers=['Tarih','Ekip','Para birimi','Yatırım','Çekim','Komisyon','Kasa farkı','Onaylı işlem','Bekleyen işlem','Reddedilen işlem','Toplam işlem'];
    const lines=[headers,...rows.map(day=>[day.date,teamName,currency,day.deposit,day.withdrawal,data.commissionEnabled?day.commission:'',day.cash,day.approvedCount||0,day.pendingCount||0,day.rejectedCount||0,day.count||0])];
    const csv='\ufeff'+lines.map(row=>row.map(csvCell).join(';')).join('\r\n'),blob=new Blob([csv],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download=`ec-pays-rapor-${teamName.toLocaleLowerCase('tr-TR').replace(/[^a-z0-9]+/gi,'-')}-${data.startDate}-${data.endDate}.csv`;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function refreshReports(){
    const range=Number(el('range')?.value||90),endKey=dayKey(new Date()),end=new Date(endKey+'T00:00:00Z'),start=new Date(end.getTime()-(range-1)*86400000);
    const requestId=++reportRequestId,requestTeamId=selectedTeamId(),requestCurrency=selectedCurrency(),params=new URLSearchParams({startDate:dayKey(start),endDate:endKey}),testRunId=new URLSearchParams(location.search).get('testRunId'),exportButton=el('exportReport');if(exportButton)exportButton.disabled=true;
    if(testRunId)params.set('testRunId',testRunId);
    if(owner&&!testRunId){params.set('currency',requestCurrency);if(requestTeamId)params.set('teamId',requestTeamId);}
    try{
      const data=await adminFetch('/finance/reconciliation?'+params.toString());if(requestId!==reportRequestId)return;const totals=data.totals||{},rows=data.days||[];latestReportData=data;latestReportTeamId=requestTeamId;latestReportCurrency=requestCurrency;if(exportButton)exportButton.disabled=false;
      el('dep').className='admin-value amount-deposit';el('wd').className='admin-value amount-withdrawal';el('commission').className='admin-value amount-commission';el('cash').className='admin-value amount-cash';
      el('dep').textContent=money(totals.deposit,selectedCurrency());el('wd').textContent=money(totals.withdrawal,selectedCurrency());el('commission').textContent=data.commissionEnabled?money(totals.commission,selectedCurrency()):'Etkin değil';
      el('cash').textContent=money(totals.cash,selectedCurrency());el('cnt').textContent=String(totals.count||0);el('pend').textContent=String(totals.pendingCount||0);
      const note=el('reportNote');if(note)note.textContent=data.commissionEnabled?(selectedTeamId()?`Seçili ekibin onaylı yatırımlarına %${Number(data.commissionPercent??3).toLocaleString('tr-TR')} oranı uygulanır.`:'Komisyon, her ekibin kendi oranına göre hesaplanır.'):'Komisyon modeli etkin değil.';
      updateChart(rows);updateTable(rows,data.commissionEnabled);
    }catch(_){if(requestId!==reportRequestId)return;latestReportData=null;if(exportButton)exportButton.disabled=true;for(const id of ['dep','wd','commission','cash','cnt','pend'])if(el(id))el(id).textContent='Veri alınamadı';const body=el('reportRows');if(body)body.innerHTML='<tr><td colspan="9">Rapor verileri alınamadı.</td></tr>';}
  }
  el('range')?.addEventListener('change',refreshReports);
  el('reportCurrency')?.addEventListener('change',refreshReports);
  teamSelect?.addEventListener('change',()=>{syncTeamCurrency();refreshReports();});
  el('exportReport')?.addEventListener('click',downloadReport);
  (async()=>{await loadTeamOptions();await refreshReports();})();
})();
