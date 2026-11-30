(function(){
  const el=id=>document.getElementById(id);
  const money=(value,currency='USDT')=>Number(value||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:currency==='TRY'?2:8})+' '+currency;
  const owner=location.pathname.includes('/owner/');
  const selectedCurrency=()=>owner?(el('reportCurrency')?.value||'USDT'):'USDT';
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
    body.innerHTML=rows.length?rows.map(day=>`<tr><td>${new Date(day.date+'T00:00:00Z').toLocaleDateString('tr-TR',{timeZone:'UTC'})}</td><td class="amount-deposit">${money(day.deposit,selectedCurrency())}</td><td class="amount-withdrawal">${money(day.withdrawal,selectedCurrency())}</td><td class="amount-commission">${commissionEnabled?money(day.commission,selectedCurrency()):'—'}</td><td class="amount-cash">${money(day.cash,selectedCurrency())}</td><td>${day.count}</td></tr>`).join(''):'<tr><td colspan="6">Seçilen dönemde kayıt yok.</td></tr>';
  }
  async function refreshReports(){
    const range=Number(el('range')?.value||90),endKey=dayKey(new Date()),end=new Date(endKey+'T00:00:00Z'),start=new Date(end.getTime()-(range-1)*86400000);
    const params=new URLSearchParams({startDate:dayKey(start),endDate:endKey}),testRunId=new URLSearchParams(location.search).get('testRunId');
    if(testRunId)params.set('testRunId',testRunId);
    if(owner&&!testRunId)params.set('currency',selectedCurrency());
    try{
      const data=await adminFetch('/finance/reconciliation?'+params.toString()),totals=data.totals||{},rows=data.days||[];
      el('dep').className='admin-value amount-deposit';el('wd').className='admin-value amount-withdrawal';el('commission').className='admin-value amount-commission';el('cash').className='admin-value amount-cash';
      el('dep').textContent=money(totals.deposit,selectedCurrency());el('wd').textContent=money(totals.withdrawal,selectedCurrency());el('commission').textContent=data.commissionEnabled?money(totals.commission,selectedCurrency()):'Etkin değil';
      el('cash').textContent=money(totals.cash,selectedCurrency());el('cnt').textContent=String(totals.count||0);el('pend').textContent=String(totals.pendingCount||0);
      const note=el('reportNote');if(note)note.textContent=data.commissionEnabled?'Onaylı yatırımlar üzerinden %3 hesaplanır.':'Komisyon modeli etkin değil.';
      updateChart(rows);updateTable(rows,data.commissionEnabled);
    }catch(_){for(const id of ['dep','wd','commission','cash','cnt','pend'])if(el(id))el(id).textContent='Veri alınamadı';const body=el('reportRows');if(body)body.innerHTML='<tr><td colspan="6">Rapor verileri alınamadı.</td></tr>';}
  }
  el('range')?.addEventListener('change',refreshReports);
  el('reportCurrency')?.addEventListener('change',refreshReports);
  refreshReports();
})();
