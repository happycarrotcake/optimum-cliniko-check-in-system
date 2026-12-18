// Things to note for the system:
// 1) On Cliniko it will not show the patient field as an insurance patient automatically—handle tracking manually in the insurance appointment tracker.
// 2) As it is the first assessment, we only generate the Initial Assessment (I/A) document.

/**
 * Optimum Physio Check-In System
 * Developed by Aishah Hussain
 * Github: @happycarrotcake
 */

const PROPS = PropertiesService.getScriptProperties();

//sets the web app in the browser
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Optimum Physio Check-In')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

//setups the link between the web app and cliniko
function clinikoRequest_(path, method = 'GET', payload = null) {
  const shard = PROPS.getProperty('CLINIKO_SHARD');
  const apiKey = PROPS.getProperty('CLINIKO_API_KEY');

  if (!shard || !apiKey) {
    throw new Error('Missing CLINIKO_SHARD or CLINIKO_API_KEY in Script Properties.');
  }

  const url = `https://api.${shard}.cliniko.com/v1${path}`;
  const token = Utilities.base64Encode(`${apiKey}:`);

  const options = {
    method: method,
    muteHttpExceptions: true,
    headers: {
      'Authorization': `Basic ${token}`,
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'OptimumPhysioKiosk/1.6 (Built by Aishah Hussain - https://github.com/happycarrotcake)'
    }
  };

  if (payload) {
    options.payload = JSON.stringify(payload);
  }

  const res = UrlFetchApp.fetch(url, options);
  const code = res.getResponseCode();
  const text = res.getContentText();

  if (code < 200 || code >= 300) {
    throw new Error(`Cliniko API error (${code}): ${text}`);
  }

  return text ? JSON.parse(text) : {};
}

//formats the phone correctly
function normalisePhone_(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('44')) {
    digits = '0' + digits.slice(2);
  }
  return digits;
}

//sets up the google chat notification system upon marking if a patient has arrived
function notifyClinicArrivals_(text) {
  const url = PROPS.getProperty('CHAT_WEBHOOK_URL');
  if (!url) return;

  UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ text: text }),
    muteHttpExceptions: true
  });
}

//formats the date to uk format so it is more readable on the form
function formatUkDate_(isoDateStr) {
  if (!isoDateStr) return '';
  const parts = String(isoDateStr).trim().split('-');
  if (parts.length !== 3) return String(isoDateStr);
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

//checks if the client is marked as a insurance 1 patient on cliniko
function parseInsuranceCustomFields(patient) {
  let insuranceStatus = "Private";
  let reviewStatus = "";

  const customData = patient.patient_custom_fields || patient.custom_fields;

  if (customData && customData.sections && Array.isArray(customData.sections)) {
    customData.sections.forEach(section => {
      if (!section.fields || !Array.isArray(section.fields)) return;

      section.fields.forEach(field => {
        const fieldName = String(field.name || "").toLowerCase();

        if (field.options && Array.isArray(field.options)) {
          field.options.forEach(opt => {
            const optName = String(opt.name || "").toLowerCase();
            const isSelected = opt.selected === true;

            if (fieldName.includes("insurance2") && isSelected && optName === "yes") {
              insuranceStatus = "Insurance - 2";
            }

            if (fieldName.includes("insurance1") && isSelected && optName === "yes") {
              insuranceStatus = "Insurance - 1";
            }
          });
        }
      });
    });
  }

  return { insuranceStatus: insuranceStatus, reviewStatus: reviewStatus };
}

//checks if the check-in details match the patient on cliniko
function bookingMatchesPatient_(appt, patientId) {
  const targetId = String(patientId);
  if (!appt) return false;

  if (appt.patient_id && String(appt.patient_id) === targetId) {
    return true;
  }

  if (appt.patient) {
    if (String(appt.patient.id || '') === targetId) {
      return true;
    }
    const selfUrl = appt.patient.links && appt.patient.links.self ? String(appt.patient.links.self) : '';
    if (selfUrl.endsWith(`/patients/${targetId}`)) {
      return true;
    }
  }

  if (Array.isArray(appt.patient_ids) && appt.patient_ids.map(String).includes(targetId)) {
    return true;
  }

  if (Array.isArray(appt.attendees)) {
    return appt.attendees.some(a => {
      if (!a || !a.patient) return false;
      if (String(a.patient.id || '') === targetId) return true;
      const aUrl = a.patient.links && a.patient.links.self ? String(a.patient.links.self) : '';
      return aUrl.endsWith(`/patients/${targetId}`);
    });
  }

  return false;
}

//checks if the check-in patient has an appointment today
function getTodayBookingForPatient_(patientId) {
  const tz = Session.getScriptTimeZone() || 'Europe/London';
  const now = new Date();
  const todayStr = Utilities.formatDate(now, tz, 'yyyy-MM-dd');

  Logger.log(`Searching appointments on ${todayStr} for patientId=${patientId}`);

  let page = 1;
  const perPage = 100;

  while (page <= 20) {
    const data = clinikoRequest_(`/appointments?page=${page}&per_page=${perPage}`);
    const appts = data.appointments || data.bookings || [];
    if (appts.length === 0) break;

    const match = appts.find(appt => {
      if (!appt || appt.cancelled_at || !appt.starts_at) return false;
      const apptLocalDate = Utilities.formatDate(new Date(appt.starts_at), tz, 'yyyy-MM-dd');
      if (apptLocalDate !== todayStr) return false;
      return bookingMatchesPatient_(appt, patientId);
    });

    if (match) {
      Logger.log(`Matched today's appointment ${match.id} (${match.starts_at}) for patient ${patientId}.`);
      return match;
    }

    const hasNext = Boolean(data.links && data.links.next);
    if (!hasNext && appts.length < perPage) break;
    page++;
  }

  Logger.log(`No non-cancelled appointment found on ${todayStr} for patient ${patientId}.`);
  return null;
}

// finishes check-in accordingly
function completePatientCheckIn_(patientId) {
  const todayBooking = getTodayBookingForPatient_(patientId);
  if (!todayBooking || !todayBooking.id) {
    Logger.log(`No active appointment found today for patient ${patientId}; no appointment patched.`);
    return { patched: false, reason: 'no_booking_today' };
  }

  const apptId = String(todayBooking.id);
  const response = clinikoRequest_(`/individual_appointments/${apptId}`, 'PATCH', {
    patient_arrived: true,
    did_not_arrive: false
  });

  Logger.log(`Patched /individual_appointments/${apptId} -> patient_arrived=${response.patient_arrived}`);
  return {
    patched: Boolean(response && response.patient_arrived === true),
    appointmentId: apptId,
    data: response
  };
}

// formats the appointment time correctly so that it is easier to read on the check-in form
function formatAppointmentTime_(isoString) {
  if (!isoString) return 'Scheduled today';
  const d = new Date(isoString);
  return Utilities.formatDate(d, Session.getScriptTimeZone() || 'Europe/London', 'HH:mm');
}

// if the patient has more than one phone number on cliniko it handles the check for that as well
function extractNormalisedPhones_(patient) {
  const list = Array.isArray(patient.patient_phone_numbers) ? patient.patient_phone_numbers : [];
  return list
    .map(ph => normalisePhone_(ph && (ph.number || ph.phone_number || '')))
    .filter(Boolean);
}

// obtains all cliniko patients to start checking if theyre on the system/ for the book-in details
function getAllClinikoPatients_() {
  let all = [];
  let page = 1;
  const perPage = 100;

  while (page <= 20) {
    const data = clinikoRequest_(`/patients?page=${page}&per_page=${perPage}`);
    const batch = data.patients || [];
    all = all.concat(batch);
    if (batch.length < perPage) break;
    page++;
  }
  return all;
}

//obtains the drive folder where automating forms happens
function getOrCreatePatientDriveFolder_(fullName) {
  const rootFolderId = PROPS.getProperty('ROOT_DRIVE_FOLDER_ID');
  if (!rootFolderId) {
    throw new Error('Missing ROOT_DRIVE_FOLDER_ID in Script Properties.');
  }
  const rootFolder = DriveApp.getFolderById(rootFolderId);
  const folders = rootFolder.getFoldersByName(fullName);
  if (folders.hasNext()) {
    return folders.next();
  }
  return rootFolder.createFolder(fullName);
}

// creates and obtains the attendance audit/check-in form template and populates it
function generateAttendanceAuditPdf_(params) {
  const templateId = PROPS.getProperty('ATTENDANCE_TEMPLATE_ID');
  if (!templateId) {
    throw new Error('Missing ATTENDANCE_TEMPLATE_ID in Script Properties.');
  }

  const tz = 'Europe/London';
  const now = new Date();
  const checkInTimeShort = Utilities.formatDate(now, tz, 'HH:mm');
  const serverTimestamp = Utilities.formatDate(now, tz, 'dd/MM/yyyy HH:mm:ss z');
  const fileDateStamp = Utilities.formatDate(now, tz, 'yyyy-MM-dd_HH-mm-ss');

  const patientFolder = getOrCreatePatientDriveFolder_(params.fullName);
  const tempDocName = `TEMP_Attendance_${params.fullName}_${fileDateStamp}`;
  const tempCopy = DriveApp.getFileById(templateId).makeCopy(tempDocName, patientFolder);

  const doc = DocumentApp.openById(tempCopy.getId());
  const body = doc.getBody();

  const replacements = {
    '{{FULL_NAME}}': params.fullName || '',
    '{{DOB}}': params.dob || 'N/A',
    '{{CLINIKO_ID}}': String(params.patientId || ''),
    '{{APPOINTMENT_ID}}': String(params.appointmentId || 'N/A'),
    '{{APPOINTMENT_DATE}}': params.appointmentDate || Utilities.formatDate(now, tz, 'dd/MM/yyyy'),
    '{{APPOINTMENT_TIME}}': params.appointmentTime || 'Scheduled Today',
    '{{CHECKIN_TIME}}': checkInTimeShort,
    '{{INSURANCE_STATUS}}': params.insuranceStatus || 'Insurance - Insurance 1',
    '{{SERVER_TIMESTAMP}}': serverTimestamp
  };

  Object.keys(replacements).forEach(placeholder => {
    body.replaceText(placeholder, replacements[placeholder]);
  });

  //insert the signature image in the placeholder
  const sigRange = body.findText('\\{\\{SIGNATURE\\}\\}');
  if (sigRange && params.signatureDataUrl) {
    const base64Data = params.signatureDataUrl.replace(/^data:image\/png;base64,/, '');
    const sigBlob = Utilities.newBlob(Utilities.base64Decode(base64Data), 'image/png', 'signature.png');

    const el = sigRange.getElement();
    const parent = el.getParent();
    el.asText().setText('');

    if (parent.getType() === DocumentApp.ElementType.PARAGRAPH) {
      const img = parent.asParagraph().appendInlineImage(sigBlob);
      // Scale neatly to fit template signature box while keeping aspect ratio
      const origW = img.getWidth();
      const origH = img.getHeight();
      if (origW > 0) {
        const targetW = 220;
        img.setWidth(targetW);
        img.setHeight(Math.round((origH / origW) * targetW));
      }
    }
  } else {
    body.replaceText('\\{\\{SIGNATURE\\}\\}', '[Signature Not Captured]');
  }

  doc.saveAndClose();

  //exports the unchangable PDF and remove the editable Google Doc copy, and uses a hash for validation
  const pdfBlob = tempCopy.getAs('application/pdf');
  const pdfFileName = `Attendance Record - ${params.fullName} - ${fileDateStamp}.pdf`;
  pdfBlob.setName(pdfFileName);

  const pdfFile = patientFolder.createFile(pdfBlob);
  tempCopy.setTrashed(true);

  //computes SHA-256 tamper-evidence hash of the final PDF bytes
  const digestBytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, pdfBlob.getBytes());
  const sha256Hex = digestBytes.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');

  Logger.log(`Saved unchangeable audit PDF "${pdfFileName}" (${pdfFile.getId()}) | Timestamp=${serverTimestamp} | SHA256=${sha256Hex}`);

  return {
    pdfFileId: pdfFile.getId(),
    pdfUrl: pdfFile.getUrl(),
    serverTimestamp: serverTimestamp,
    sha256: sha256Hex
  };
}

//handles the data entry of checking in
function checkInExistingPatient(input) {
  const safeInput = input || {};
  const nameQuery = (safeInput.fullName || '').trim().toLowerCase();
  const emailQuery = (safeInput.email || '').trim().toLowerCase();
  const phoneQuery = normalisePhone_(safeInput.phone);

  if (!nameQuery && !emailQuery && !phoneQuery) {
    throw new Error('Please enter your name, email address, or phone number.');
  }

  if (!nameQuery || (!emailQuery && !phoneQuery)) {
    return {
      status: 'not_found',
      message: 'Please enter your name along with your email address or phone number so we can match your record.'
    };
  }

  const patients = getAllClinikoPatients_();

  const matchedPatient = patients.find(p => {
    const fullName = `${p.first_name || ''} ${p.last_name || ''}`.trim().toLowerCase();
    const nameTokens = nameQuery.split(/\s+/).filter(Boolean);
    const nameMatches =
      fullName === nameQuery ||
      fullName.includes(nameQuery) ||
      nameTokens.every(token => fullName.includes(token));

    const pEmail = (p.email || '').trim().toLowerCase();
    const pPhones = extractNormalisedPhones_(p);
    const emailMatches = Boolean(emailQuery && pEmail && pEmail === emailQuery);
    const phoneMatches = Boolean(phoneQuery && pPhones.includes(phoneQuery));

    return nameMatches && (emailMatches || phoneMatches);
  });

  if (!matchedPatient) {
    return {
      status: 'not_found',
      message: 'We could not find a matching record. Please wait for NAME to be free and we will check you in.'
    };
  }

  const todayBooking = getTodayBookingForPatient_(matchedPatient.id);
  if (!todayBooking) {
    return {
      status: 'not_found',
      message: `We found a profile for ${matchedPatient.first_name || 'you'}, but could not find an appointment booked for today. Please speak with NAME at reception.`
    };
  }

  const fullPatientRecord = clinikoRequest_(`/patients/${matchedPatient.id}`);
  const parsedFields = parseInsuranceCustomFields(fullPatientRecord);
  const requiresSignature = (parsedFields.insuranceStatus === 'Insurance - 1');

  const displayName = `${matchedPatient.first_name || ''} ${matchedPatient.last_name || ''}`.trim() || 'Patient on file';
  const apptTime = formatAppointmentTime_(todayBooking.starts_at);

  return {
    status: 'needs_confirmation',
    patientId: matchedPatient.id,
    firstName: matchedPatient.first_name || 'there',
    displayName: displayName,
    appointmentTime: apptTime,
    maskedEmail: matchedPatient.email || emailQuery,
    maskedPhone: safeInput.phone || 'Matched phone on file',
    requiresSignature: requiresSignature,
    insuranceStatus: parsedFields.insuranceStatus
  };
}

//checks the patient exists on the system and then further checks for details
function confirmExistingPatientMatch(patientId, signatureDataUrl) {
  if (!patientId) {
    throw new Error('Missing patient reference.');
  }

  const matched = clinikoRequest_(`/patients/${patientId}`);
  const parsedFields = parseInsuranceCustomFields(matched);
  const isinsurance1 = (parsedFields.insuranceStatus === 'Insurance - 1');

  if (isinsurance1 && (!signatureDataUrl || !String(signatureDataUrl).startsWith('data:image/png;base64,'))) {
    throw new Error('Please provide your signature before confirming check-in.');
  }

  const firstName = (matched && matched.first_name) ? matched.first_name : 'there';
  const fullName = matched
    ? `${matched.first_name || ''} ${matched.last_name || ''}`.trim() || firstName
    : firstName;

  const tz = 'Europe/London';
  const todayBooking = getTodayBookingForPatient_(patientId);
  const apptTimeRaw = todayBooking && todayBooking.starts_at
    ? formatAppointmentTime_(todayBooking.starts_at)
    : 'Scheduled today';
  const apptDateFormatted = todayBooking && todayBooking.starts_at
    ? Utilities.formatDate(new Date(todayBooking.starts_at), tz, 'dd/MM/yyyy')
    : Utilities.formatDate(new Date(), tz, 'dd/MM/yyyy');

  const checkInResult = completePatientCheckIn_(patientId);
  Logger.log(`Check-in result for patient ${patientId}: ${JSON.stringify(checkInResult)}`);

  let auditNotice = '';
  if (isinsurance1) {
    const auditPdf = generateAttendanceAuditPdf_({
      fullName: fullName,
      dob: formatUkDate_(matched.date_of_birth) || 'N/A',
      patientId: patientId,
      appointmentId: todayBooking ? todayBooking.id : 'N/A',
      appointmentDate: apptDateFormatted,
      appointmentTime: apptTimeRaw,
      insuranceStatus: parsedFields.insuranceStatus,
      signatureDataUrl: signatureDataUrl
    });
    auditNotice = ` [Optimum Physio Signed Check-in Audit PDF saved @ ${auditPdf.serverTimestamp}]`;
  }

  const apptTimeLabel = todayBooking && todayBooking.starts_at ? ` (${apptTimeRaw})` : '';
  notifyClinicArrivals_(`Check-in: ${fullName}${apptTimeLabel} has arrived at reception.${auditNotice}`);

  return {
    checkedIn: true,
    clinikoArrivedUpdated: Boolean(checkInResult && checkInResult.patched),
    message: `You're checked in for today, ${firstName}. Please take a seat and NAME will be with you shortly.`
  };
}

//fast walk-in insurance registration
function registerWalkInInsurancePatient(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('Missing walk-in form data.');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const cache = CacheService.getScriptCache();
    const subId = String(data.submissionId || '').trim();
    if (subId) {
      const cachedResult = cache.get(subId);
      if (cachedResult) {
        return JSON.parse(cachedResult);
      }
    }

    const nameParts = (data.fullName || '').trim().split(/\s+/);
    const firstName = nameParts.shift() || 'Walk-in';
    const lastName = nameParts.join(' ') || 'Patient';

    const patientPayload = {
      first_name: firstName,
      last_name: lastName,
      date_of_birth: data.dob || null,
      email: data.email || null,
      address_1: data.address || null,
      city: data.city || null,
      post_code: data.postcode || null,
      accepted_privacy_policy: true,
      patient_phone_numbers: data.phone ? [{ number: data.phone, phone_type: 'Mobile' }] : []
    };

    // 1. Create patient in Cliniko
    Logger.log('Step 1: Creating patient in Cliniko...');
    const createdPatient = clinikoRequest_('/patients', 'POST', patientPayload);
    const patientId = createdPatient.id;
    if (!patientId) {
      throw new Error('Patient was created, but no Cliniko ID was returned.');
    }

    // 2. Build walk-in summary & notify clinic
    Logger.log('Step 2: Sending Google Chat notification...');
    const formattedDob = formatUkDate_(data.dob);
    const formattedAccidentDate = formatUkDate_(data.accidentDate);
    const formattedAddress = [data.address, data.city, data.postcode].filter(Boolean).join(', ');

    const noteLines = [
      'Walk in (Initial Assessment)',
      `Insurance Provider: ${data.insurance || 'Insurance 1'}`,
      `Claim / Reference Number: ${data.policyNumber || 'N/A'}`,
      `Full Name: ${data.fullName}`,
      `Date of Birth: ${formattedDob || 'N/A'}`,
      `Phone: ${data.phone || 'N/A'}`,
      `Email: ${data.email || 'N/A'}`,
      `Address: ${formattedAddress || 'N/A'}`,
      `Accident Date: ${formattedAccidentDate || 'N/A'}`
    ];
    const noteBody = noteLines.join('\n');

    notifyClinicArrivals_(
      `Walk-in (${data.insurance || 'Insurance 1'}): ${data.fullName} has arrived for a Walk-in Initial Assessment.`
    );

    // 3. Create patient folder in Drive & generate Initial Assessment form only
    Logger.log('Step 3: Creating Drive folder & copying IA template...');
    const rootFolderId = PROPS.getProperty('ROOT_DRIVE_FOLDER_ID');
    const iaTemplateId = PROPS.getProperty('IA_TEMPLATE_ID');
    if (!rootFolderId || !iaTemplateId) {
      throw new Error('Missing Drive folder or template IDs in Script Properties.');
    }

    const patientFolder = getOrCreatePatientDriveFolder_(data.fullName);
    const copy = DriveApp.getFileById(iaTemplateId)
      .makeCopy(`Initial Assessment - ${data.fullName}`, patientFolder);

    const replacements = {
      '{{FULL_NAME}}': data.fullName || '',
      '{{FIRST_NAME}}': firstName,
      '{{LAST_NAME}}': lastName,
      '{{CLINIKO_ID}}': String(patientId),
      '{{DOB}}': formattedDob,
      '{{PHONE}}': data.phone || '',
      '{{EMAIL}}': data.email || '',
      '{{ADDRESS}}': formattedAddress,
      '{{INSURANCE}}': data.insurance || 'Insurance 1',
      '{{POLICY_NUMBER}}': data.policyNumber || '',
      '{{ACCIDENT_DATE}}': formattedAccidentDate,
      '{{WALK_IN_NOTE}}': noteBody
    };

    Logger.log('Step 4: Opening & saving Google Doc...');
    const doc = DocumentApp.openById(copy.getId());
    const body = doc.getBody();
    Object.keys(replacements).forEach(placeholder => {
      body.replaceText(placeholder, replacements[placeholder]);
    });
    doc.saveAndClose();

    const result = {
      success: true,
      patientId: patientId,
      folderUrl: patientFolder.getUrl(),
      filesCreated: 1
    };

    if (subId) {
      cache.put(subId, JSON.stringify(result), 120);
    }

    return result;
  } finally {
    lock.releaseLock();
  }
}
