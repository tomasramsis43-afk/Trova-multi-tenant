// Runs before the first paint. With English chosen, the direction is set at once and the
// Arabic the server sent stays hidden until LocaleRoot has the English tree. If the scripts
// never get that far, the page is shown in Arabic after a few seconds.
export const languageScript = `try{if(localStorage.getItem('trova-lang')==='en'&&!/^\\/(s|u)(\\/|$)/.test(location.pathname)){var d=document.documentElement;d.lang='en';d.dir='ltr';d.dataset.i18n='loading';setTimeout(function(){if(d.dataset.i18n){d.dataset.i18nLate='1';delete d.dataset.i18n;d.lang='ar';d.dir='rtl'}},5000)}}catch(e){}`;
