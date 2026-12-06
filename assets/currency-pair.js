(()=>{
  const format=value=>Number(value||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:2});
  window.SafePaysCurrencyPair={
    set(element,values={}){
      if(!element)return;
      const wrap=document.createElement('span');wrap.className='currency-pair-lines';
      for(const currency of ['TRY','USDT']){
        const line=document.createElement('span'),label=document.createElement('b'),amount=document.createElement('span');
        line.className='currency-pair-line';label.textContent=currency;amount.textContent=format(values[currency]);line.append(label,amount);wrap.append(line);
      }
      element.replaceChildren(wrap);
    }
  };
})();
