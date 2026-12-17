const el=id=>document.getElementById(id);
const supportEsc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isOwnerSupport=()=>location.pathname.includes('/owner/')||document.documentElement.classList.contains('owner-portal');
let supportTickets=[],selectedTicketId=null,supportAccounts=[];
function supportAttachmentLinks(attachments){return (attachments||[]).map(file=>file.type?.startsWith('image/')?`<a class="support-attachment-link" href="${supportEsc(file.data)}" target="_blank" rel="noopener noreferrer"><img src="${supportEsc(file.data)}" alt="${supportEsc(file.name)}" style="display:block;max-width:100%;max-height:420px;object-fit:contain;border-radius:9px;margin:8px 0"><span>Görseli aç · ${supportEsc(file.name)}</span></a>`:`<a class="support-attachment-link" href="${supportEsc(file.data)}" target="_blank" rel="noopener noreferrer" download="${supportEsc(file.name)}">PDF · ${supportEsc(file.name)}</a>`).join('');}
function assignmentOptions(ticket){
  if(!isOwnerSupport()||ticket.kind==='team_issue')return '';
  const options=['<option value="">Atanmamış · yalnızca Owner</option>',...supportAccounts.map(account=>`<option value="${supportEsc(account.id)}" ${String(account.id)===String(ticket.assignedSupportId||'')?'selected':''}>${supportEsc(account.displayName||account.email||account.id)}</option>`)].join('');
  return `<label class="ticket-assignment"><span>Destek hesabı</span><select data-ticket-assignment="${supportEsc(ticket.id)}" aria-label="${supportEsc(ticket.subject)} destek hesabı">${options}</select></label>`;
}
function renderTicketList(){
  const host=el('ticketList');
  host.innerHTML=supportTickets.map(t=>{const name=[t.firstName||t.user?.firstName,t.lastName||t.user?.lastName].filter(Boolean).join(' ')||t.userId;return `<div class="ticket-item-wrap"><button class="ticket-item ${t.id===selectedTicketId?'active':''}" onclick="selectTicket('${supportEsc(t.id)}')"><strong>${supportEsc(t.subject)}</strong><small>${supportEsc(name)} · ${supportEsc(t.email||t.user?.email||'')} · ${new Date(t.updatedAt).toLocaleString('tr-TR')}</small><small>${supportEsc(t.status)} · ${(t.messages||[]).length} mesaj${t.assignedSupportName?` · ${supportEsc(t.assignedSupportName)}`:''}</small></button>${assignmentOptions(t)}</div>`}).join('')||'<div class="empty">Henüz destek talebi yok.</div>';
  host.querySelectorAll('[data-ticket-assignment]').forEach(select=>select.addEventListener('change',()=>assignSupportTicket(select.dataset.ticketAssignment,select.value)));
}
function renderThread(ticket){
  if(!ticket){el('threadTitle').textContent='Bir talep seçin';el('threadMeta').textContent='';el('threadMessages').innerHTML='<div class="empty">Mesajlar burada görüntülenir.</div>';return;}
  el('threadTitle').textContent=ticket.subject;el('threadMeta').textContent=`${ticket.kind==='team_issue'?'Ekip':'Üye'} · ${ticket.user?.firstName||ticket.firstName||''} ${ticket.user?.lastName||ticket.lastName||''} · ${ticket.email||ticket.user?.email||ticket.userId} · ${ticket.status}${ticket.assignedSupportName?` · ${ticket.assignedSupportName}`:''}`;
  el('threadMessages').innerHTML=(ticket.messages||[]).map(m=>`<div class="thread-message ${m.senderRole==='admin'?'admin':''}"><small>${m.senderRole==='admin'?supportEsc(m.senderId||'Destek ekibi'):ticket.kind==='team_issue'?supportEsc(ticket.firstName||ticket.email||'Ekip'):'Üye'} · ${new Date(m.createdAt).toLocaleString('tr-TR')}</small><br>${supportEsc(m.message||'Ek dosya gönderildi.')}${supportAttachmentLinks(m.attachments)}</div>`).join('')||'<div class="empty">Mesaj yok.</div>';el('threadMessages').scrollTop=el('threadMessages').scrollHeight;
}
async function loadSupportAccounts(){
  if(!isOwnerSupport())return;
  try{const d=await adminFetch('/team-accounts');supportAccounts=(d.accounts||[]).filter(account=>account.accessRole==='support_staff'&&account.active!==false&&!account.deletedAt).sort((a,b)=>String(a.displayName||a.email).localeCompare(String(b.displayName||b.email),'tr'));}catch(_){supportAccounts=[];}
}
async function loadTickets(){
  try{await loadSupportAccounts();const d=await adminFetch('/support/tickets');supportTickets=d.tickets||[];if(!supportTickets.some(t=>t.id===selectedTicketId))selectedTicketId=supportTickets[0]?.id||null;renderTicketList();renderThread(supportTickets.find(t=>t.id===selectedTicketId)||null);}
  catch(e){el('ticketList').innerHTML='<div class="empty">Talepler alınamadı: '+supportEsc(e.message)+'</div>';}
}
function selectTicket(id){selectedTicketId=id;renderTicketList();renderThread(supportTickets.find(t=>t.id===id)||null);if(el('supportMessage'))el('supportMessage').textContent='';}
async function assignSupportTicket(ticketId,supportId){
  const ticket=supportTickets.find(item=>item.id===ticketId);if(!ticket||!isOwnerSupport())return;
  const previousId=ticket.assignedSupportId||'',previousName=ticket.assignedSupportName||'';
  try{const result=await adminFetch(`/support/tickets/${encodeURIComponent(ticketId)}/assignment`,{method:'POST',body:JSON.stringify({supportId:supportId||null})});ticket.assignedSupportId=result.assignedSupportId||null;ticket.assignedSupportName=result.assignedSupportName||null;renderTicketList();renderThread(ticket);if(el('supportMessage'))el('supportMessage').textContent=result.assignedSupportName?`Talep ${result.assignedSupportName} hesabına atandı.`:'Talep Owner kuyruğuna alındı.';}
  catch(error){ticket.assignedSupportId=previousId||null;ticket.assignedSupportName=previousName||null;renderTicketList();if(el('supportMessage'))el('supportMessage').textContent='Atama kaydedilemedi: '+error.message;}
}
async function sendReply(){
  const ticket=supportTickets.find(t=>t.id===selectedTicketId),message=el('replyText').value.trim();if(!ticket||!message)return;
  try{const endpoint=ticket.kind==='team_issue'?`/support/team-issues/${encodeURIComponent(ticket.id)}/messages`:`/support/tickets/${encodeURIComponent(ticket.id)}/messages`;await adminFetch(endpoint,{method:'POST',body:JSON.stringify({message})});el('replyText').value='';el('supportMessage').textContent='Yanıt kaydedildi.';await loadTickets();}
  catch(e){el('supportMessage').textContent='Yanıt gönderilemedi: '+e.message;}
}
window.loadTickets=loadTickets;window.selectTicket=selectTicket;window.sendReply=sendReply;window.assignSupportTicket=assignSupportTicket;
loadTickets();setInterval(loadTickets,20000);
