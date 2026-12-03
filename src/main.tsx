import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './ui/App'
import './ui/game.css'
import { registerServiceWorker } from './pwa/registerServiceWorker'

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
registerServiceWorker()
