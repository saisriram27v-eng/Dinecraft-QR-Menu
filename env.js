require('fs').writeFileSync('config.js','window.BASE_URL='+JSON.stringify(process.env.PUBLIC_URL||'')+';')
