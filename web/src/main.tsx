import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { trackPush } from '@/lib/track'
import App from './App.tsx'

trackPush()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
