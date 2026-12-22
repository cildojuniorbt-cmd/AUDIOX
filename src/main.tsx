import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './style.css'
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
if (import.meta.env.VITE_SELFTEST) void import('./lib/selftest').then(test => setTimeout(() => void test.runSelfTest(), 3000))
