(function(){
  const $=id=>document.getElementById(id),enabled=$('memberPagesEnabled'),status=$('memberPagesStatus'),message=$('memberPagesMsg'),button=$('saveMemberPagesBtn');
  function paint(access){const active=access?.enabled!==false;enabled.checked=active;status.textContent=active?'AÇIK':'KAPALI';status.className='maint-status '+(active?'on':'off');}
  async function load(){try{const data=await adminFetch('/member-pages-access');paint(data.access);}catch(error){message.textContent='Üye erişim durumu alınamadı: '+error.message;}}
  button.addEventListener('click',async()=>{button.disabled=true;message.textContent='Kaydediliyor…';try{const data=await adminFetch('/member-pages-access',{method:'POST',body:JSON.stringify({enabled:enabled.checked})});paint(data.access);message.textContent=data.access.enabled?'Üye erişimi açıldı.':'Üye erişimi kapatıldı.';}catch(error){message.textContent=error.message;}finally{button.disabled=false;}});
  load();
})();
