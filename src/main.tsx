import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './style.css'

// The service worker adds cross-origin isolation headers (multithreaded AI). The first page load happens before it
// controls the page, so reload once when it takes over, unless a separation is running.
if ('serviceWorker' in navigator && !window.crossOriginIsolated) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if ((window as Window & { __audioxBusy?: boolean }).__audioxBusy) return
    try {
      if (sessionStorage.getItem('audiox-isolation-reload')) return
      sessionStorage.setItem('audiox-isolation-reload', '1')
    } catch {
      return
    }
    window.location.reload()
  })
}
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)