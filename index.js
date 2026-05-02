const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs').promises;
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || '/data/reservations.json';

// Middleware
app.use(cors());
app.use(express.json());

// Logging middleware
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

// Initialize data structure
let botData = {
  isActive: false,
  lastCheck: null,
  reservations: [],
  logs: [],
  settings: {
    preferredTimes: ['09:00', '10:00', '11:00'],
    userInfo: {
      name: '',
      email: '',
      phone: ''
    }
  }
};

// Load data from file
async function loadData() {
  try {
    const data = await fs.readFile(DB_PATH, 'utf8');
    botData = { ...botData, ...JSON.parse(data) };
    console.log('Data loaded from file');
  } catch (error) {
    console.log('No existing data file, using defaults');
  }
}

// Save data to file
async function saveData() {
  try {
    await fs.mkdir(path.dirname(DB_PATH), { recursive: true });
    await fs.writeFile(DB_PATH, JSON.stringify(botData, null, 2));
  } catch (error) {
    console.error('Error saving data:', error);
  }
}

// Add log entry
function addLog(message, type = 'info') {
  const log = {
    timestamp: new Date().toISOString(),
    message,
    type
  };
  botData.logs.unshift(log);
  // Keep only last 100 logs
  if (botData.logs.length > 100) {
    botData.logs = botData.logs.slice(0, 100);
  }
  saveData();
  console.log(`[${type.toUpperCase()}] ${message}`);
}

// Get next Friday dates
function getUpcomingFridays(count = 4) {
  const fridays = [];
  const today = new Date();
  const currentDay = today.getDay();
  
  // Calculate days until next Friday (5 = Friday)
  let daysUntilFriday = (5 - currentDay + 7) % 7;
  if (daysUntilFriday === 0 && today.getHours() >= 12) {
    daysUntilFriday = 7; // If it's Friday afternoon, get next Friday
  }
  
  for (let i = 0; i < count; i++) {
    const friday = new Date(today);
    friday.setDate(today.getDate() + daysUntilFriday + (i * 7));
    fridays.push(friday.toISOString().split('T')[0]);
  }
  
  return fridays;
}

// Mock SF Rec Park API interaction
async function checkCourtAvailability(date) {
  try {
    // Simulate API call delay
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    // Mock availability data
    const times = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00'];
    const availability = times.map(time => ({
      time,
      available: Math.random() > 0.3, // 70% chance of being available
      courtNumber: Math.floor(Math.random() * 6) + 1
    }));
    
    return availability;
  } catch (error) {
    throw new Error(`Failed to check availability: ${error.message}`);
  }
}

// Mock reservation attempt
async function attemptReservation(date, time, courtNumber) {
  try {
    // Simulate reservation process
    await new Promise(resolve => setTimeout(resolve, 2000));
    
    // 80% success rate for mock
    const success = Math.random() > 0.2;
    
    if (success) {
      const reservation = {
        id: Date.now().toString(),
        date,
        time,
        courtNumber,
        status: 'confirmed',
        reservedAt: new Date().toISOString()
      };
      
      botData.reservations.push(reservation);
      addLog(`Successfully reserved Court ${courtNumber} on ${date} at ${time}`, 'success');
      return reservation;
    } else {
      throw new Error('Reservation failed - court may have been taken');
    }
  } catch (error) {
    addLog(`Failed to reserve court on ${date} at ${time}: ${error.message}`, 'error');
    throw error;
  }
}

// Main bot logic
async function runReservationBot() {
  if (!botData.isActive) {
    return;
  }
  
  addLog('Starting reservation check...');
  botData.lastCheck = new Date().toISOString();
  
  try {
    const fridays = getUpcomingFridays();
    
    for (const friday of fridays) {
      // Check if we already have a reservation for this Friday
      const existingReservation = botData.reservations.find(r => 
        r.date === friday && r.status === 'confirmed'
      );
      
      if (existingReservation) {
        continue;
      }
      
      addLog(`Checking availability for ${friday}`);
      const availability = await checkCourtAvailability(friday);
      
      // Try to reserve preferred times
      for (const preferredTime of botData.settings.preferredTimes) {
        const availableSlot = availability.find(slot => 
          slot.time === preferredTime && slot.available
        );
        
        if (availableSlot) {
          try {
            await attemptReservation(friday, availableSlot.time, availableSlot.courtNumber);
            break; // Successfully reserved, move to next Friday
          } catch (error) {
            // Continue to next preferred time
          }
        }
      }
    }
  } catch (error) {
    addLog(`Bot error: ${error.message}`, 'error');
  }
  
  await saveData();
}

// Schedule bot to run every hour during business hours
cron.schedule('0 8-17 * * *', () => {
  runReservationBot();
});

// Health check
app.get('/', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'Court Reservation Bot',
    timestamp: new Date().toISOString()
  });
});

// Get bot status
app.get('/api/status', (req, res) => {
  res.json({
    isActive: botData.isActive,
    lastCheck: botData.lastCheck,
    reservationCount: botData.reservations.length,
    upcomingFridays: getUpcomingFridays()
  });
});

// Get reservations
app.get('/api/reservations', (req, res) => {
  res.json(botData.reservations.sort((a, b) => new Date(a.date) - new Date(b.date)));
});

// Get logs
app.get('/api/logs', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  res.json(botData.logs.slice(0, limit));
});

// Toggle bot
app.post('/api/bot/toggle', (req, res) => {
  botData.isActive = !botData.isActive;
  addLog(`Bot ${botData.isActive ? 'activated' : 'deactivated'}`);
  saveData();
  res.json({ isActive: botData.isActive });
});

// Update settings
app.post('/api/settings', (req, res) => {
  botData.settings = { ...botData.settings, ...req.body };
  addLog('Settings updated');
  saveData();
  res.json(botData.settings);
});

// Get settings
app.get('/api/settings', (req, res) => {
  res.json(botData.settings);
});

// Manual bot run
app.post('/api/bot/run', async (req, res) => {
  try {
    await runReservationBot();
    res.json({ message: 'Bot run completed' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Cancel reservation
app.delete('/api/reservations/:id', async (req, res) => {
  const { id } = req.params;
  const index = botData.reservations.findIndex(r => r.id === id);
  
  if (index === -1) {
    return res.status(404).json({ error: 'Reservation not found' });
  }
  
  botData.reservations[index].status = 'cancelled';
  addLog(`Cancelled reservation for ${botData.reservations[index].date}`);
  await saveData();
  
  res.json({ message: 'Reservation cancelled' });
});

// Initialize and start server
loadData().then(() => {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    addLog('Server started');
  });
});