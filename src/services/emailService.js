const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.ALERT_EMAIL,
    pass: process.env.ALERT_EMAIL_PASSWORD
  }
});

async function sendAlertEmail(alert) {
  try {
    const mailOptions = {
      from: process.env.ALERT_EMAIL,
      to: process.env.ALERT_RECEIVER,
      subject: `🚨 StreamPulse Alert: ${alert.type}`,
      html: `
        <h2>Security Alert Detected</h2>

        <p><strong>Type:</strong> ${alert.type}</p>
        <p><strong>Severity:</strong> ${alert.severity}</p>
        <p><strong>Confidence:</strong> ${alert.confidence}</p>

        <h3>Details</h3>

        <pre>${JSON.stringify(alert.details, null, 2)}</pre>

        <p>
          Generated at:
          ${new Date().toISOString()}
        </p>
      `
    };

    await transporter.sendMail(mailOptions);

    console.log('✅ Alert email sent');

  } catch (err) {
    console.error('❌ Email send failed:', err);
  }
}

module.exports = {
  sendAlertEmail
};