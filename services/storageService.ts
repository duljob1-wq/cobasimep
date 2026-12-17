import { Training, Response, GlobalQuestion, Contact, AppSettings, TrainingTheme, GuestEntry, Facilitator } from '../types';
import { db } from './firebaseConfig';
import { 
  collection, 
  doc, 
  getDocs, 
  getDoc, 
  setDoc, 
  deleteDoc, 
  query, 
  where, 
  orderBy, 
  limit, 
  writeBatch,
  Timestamp,
  getCountFromServer 
} from 'firebase/firestore';
import { v4 as uuidv4 } from 'uuid';

const RESPONDENT_HISTORY_KEY = 'simep_respondent_history_v1';

// --- CACHE KEYS FOR INSTANT LOCAL-FIRST LOADING ---
const CACHE_KEYS = {
    TRAININGS: 'simep_cache_trainings_v1',
    TRAINING_PREFIX: 'simep_cache_training_v1_',
    SETTINGS: 'simep_cache_settings_v1',
    GLOBAL_QUESTIONS: 'simep_cache_gq_v1',
    THEMES: 'simep_cache_themes_v1',
    CONTACTS: 'simep_cache_contacts_v1',
    GUEST_ENTRIES: 'simep_cache_guest_v1'
};

// --- HELPER: SANITIZE FIRESTORE DATA ---
const sanitizeData = <T>(data: T): T => {
    return JSON.parse(JSON.stringify(data));
};

// --- INITIALIZATION ---
const ensureDefaults = async () => {
    try {
        const qCol = collection(db, 'global_questions');
        const snap = await getDocs(query(qCol, limit(1)));
        
        if (snap.empty) {
            const batch = writeBatch(db);
            const defaults = [
                { id: uuidv4(), label: 'Penguasaan Materi', type: 'star', category: 'facilitator', isDefault: true },
                { id: uuidv4(), label: 'Metode Penyampaian', type: 'star', category: 'facilitator', isDefault: true },
                { id: uuidv4(), label: 'Interaksi dengan Peserta', type: 'slider', category: 'facilitator', isDefault: true },
                { id: uuidv4(), label: 'Kenyamanan Ruangan', type: 'star', category: 'process', isDefault: true },
                { id: uuidv4(), label: 'Kualitas Konsumsi', type: 'star', category: 'process', isDefault: true },
            ];
            
            defaults.forEach((item) => {
                const ref = doc(db, 'global_questions', item.id);
                // @ts-ignore
                batch.set(ref, item);
            });

            const settingsRef = doc(db, 'settings', 'global');
            const defaultSettings: AppSettings = {
                waApiKey: 'EK2EfGtaTtnQxdwTnWW7',
                waBaseUrl: 'https://api.fonnte.com/send',
                waHeader: 'SIMEP - Laporan Evaluasi Otomatis --- UPT LATKESMAS MURNAJATI',
                waFooter: 'Terima kasih telah memberikan yang terbaik !\nSIMEP (Sistem Informasi Monitoring dan Evaluasi Pelatihan).',
                defaultTrainingDescription: 'Silakan isi evaluasi ini dengan objektif demi peningkatan kualitas pelatihan kami.',
                isGuestBookOpen: false,
                adminPassword: '12345',
                superAdminPassword: 'supersimep',
                deletePassword: 'adm123',
                signatureTitle: 'Kepala Seksi Penyelenggaraan Pelatihan',
                signatureName: 'MUNCUL WIYANA, S.Kep., Ns., M.Kep.',
                signatureNIP: '19710124 199703 1 004'
            };
            batch.set(settingsRef, defaultSettings);
            localStorage.setItem(CACHE_KEYS.SETTINGS, JSON.stringify(defaultSettings));

            await batch.commit();
            console.log("Firebase initialized with defaults.");
        }
    } catch (e) {
        console.error("Ensure defaults error:", e);
    }
};

// Call once
ensureDefaults();

// --- TRAININGS (Stale-While-Revalidate for Instant Load) ---

export const getTrainings = async (): Promise<Training[]> => {
    try {
        let cached: Training[] = [];
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        // Background sync
        getDocs(query(collection(db, 'trainings'), orderBy('createdAt', 'desc')))
            .then(snapshot => {
                const fresh = snapshot.docs.map(doc => doc.data() as Training);
                localStorage.setItem(CACHE_KEYS.TRAININGS, JSON.stringify(fresh));
            })
            .catch(err => console.error("Background trainings sync error:", err));

        if (cached.length > 0) return cached;

        const q = query(collection(db, 'trainings'), orderBy('createdAt', 'desc'));
        const snapshot = await getDocs(q);
        const fresh = snapshot.docs.map(doc => doc.data() as Training);
        localStorage.setItem(CACHE_KEYS.TRAININGS, JSON.stringify(fresh));
        return fresh;
    } catch (error) {
        console.error("Error getting trainings:", error);
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return [];
    }
};

export const saveTraining = async (training: Training): Promise<void> => {
    if (!training.accessCode) training.accessCode = Math.random().toString(36).substring(2, 7).toUpperCase();
    try {
        const cleanTraining = sanitizeData(training);
        await setDoc(doc(db, 'trainings', training.id), cleanTraining);
        
        // Update cache
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
            let cached: Training[] = cachedStr ? JSON.parse(cachedStr) : [];
            const idx = cached.findIndex(t => t.id === training.id);
            if (idx >= 0) {
                cached[idx] = training;
            } else {
                cached.unshift(training);
            }
            localStorage.setItem(CACHE_KEYS.TRAININGS, JSON.stringify(cached));
            localStorage.setItem(CACHE_KEYS.TRAINING_PREFIX + training.id, JSON.stringify(training));
        } catch (e) {}
    } catch (error) {
        console.error("Error saving training:", error);
        throw error;
    }
};

export const deleteTraining = async (id: string): Promise<void> => {
    try {
        await deleteDoc(doc(db, 'trainings', id));
        
        const respQuery = query(collection(db, 'responses'), where('trainingId', '==', id));
        const respSnap = await getDocs(respQuery);
        
        const batch = writeBatch(db);
        respSnap.forEach((doc) => {
            batch.delete(doc.ref);
        });
        await batch.commit();

        // Update cache
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
            if (cachedStr) {
                let cached: Training[] = JSON.parse(cachedStr);
                cached = cached.filter(t => t.id !== id);
                localStorage.setItem(CACHE_KEYS.TRAININGS, JSON.stringify(cached));
            }
            localStorage.removeItem(CACHE_KEYS.TRAINING_PREFIX + id);
        } catch (e) {}
    } catch (error) {
        console.error("Error deleting training:", error);
        throw error;
    }
};

export const getTrainingById = async (id: string): Promise<Training | undefined> => {
    try {
        let cached: Training | undefined = undefined;
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.TRAINING_PREFIX + id);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        // Background sync
        getDoc(doc(db, 'trainings', id))
            .then(docSnap => {
                if (docSnap.exists()) {
                    const fresh = docSnap.data() as Training;
                    localStorage.setItem(CACHE_KEYS.TRAINING_PREFIX + id, JSON.stringify(fresh));
                }
            })
            .catch(err => console.error("Background training by id sync error:", err));

        if (cached) return cached;

        const docRef = doc(db, 'trainings', id);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
            const fresh = docSnap.data() as Training;
            localStorage.setItem(CACHE_KEYS.TRAINING_PREFIX + id, JSON.stringify(fresh));
            return fresh;
        }
        return undefined;
    } catch (error) {
        console.error("Error getting training by ID:", error);
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.TRAINING_PREFIX + id);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return undefined;
    }
};

export const getTrainingByCode = async (code: string): Promise<Training | undefined> => {
    try {
        // Check in cached trainings first
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
            if (cachedStr) {
                const cached: Training[] = JSON.parse(cachedStr);
                const found = cached.find(t => t.accessCode === code.toUpperCase());
                if (found) return found;
            }
        } catch (e) {}

        const q = query(collection(db, 'trainings'), where('accessCode', '==', code.toUpperCase()), limit(1));
        const snapshot = await getDocs(q);
        if (!snapshot.empty) {
            return snapshot.docs[0].data() as Training;
        }
        return undefined;
    } catch (error) {
        console.error("Error getting training by code:", error);
        return undefined;
    }
};

// --- RESPONSES ---

const RESPONSES_CACHE_PREFIX = 'simep_cache_responses_v1_';

export const getResponses = async (trainingId: string): Promise<Response[]> => {
    const cacheKey = RESPONSES_CACHE_PREFIX + trainingId;
    try {
        let cached: Response[] = [];
        try {
            const cachedStr = localStorage.getItem(cacheKey);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        // Background sync
        getDocs(query(collection(db, 'responses'), where('trainingId', '==', trainingId)))
            .then(snapshot => {
                const fresh = snapshot.docs.map(doc => doc.data() as Response);
                localStorage.setItem(cacheKey, JSON.stringify(fresh));
            })
            .catch(err => {});

        if (cached.length > 0) return cached;

        const q = query(collection(db, 'responses'), where('trainingId', '==', trainingId));
        const snapshot = await getDocs(q);
        const fresh = snapshot.docs.map(doc => doc.data() as Response);
        localStorage.setItem(cacheKey, JSON.stringify(fresh));
        return fresh;
    } catch (error) {
        console.error("Error getting responses:", error);
        try {
            const cachedStr = localStorage.getItem(cacheKey);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return [];
    }
};

export const saveResponse = async (response: Response): Promise<void> => {
    try {
        const cleanResponse = sanitizeData(response);
        await setDoc(doc(db, 'responses', response.id), cleanResponse);

        try {
            const cacheKey = RESPONSES_CACHE_PREFIX + response.trainingId;
            const cachedStr = localStorage.getItem(cacheKey);
            let cached: Response[] = cachedStr ? JSON.parse(cachedStr) : [];
            const idx = cached.findIndex(r => r.id === response.id);
            if (idx >= 0) {
                cached[idx] = response;
            } else {
                cached.push(response);
            }
            localStorage.setItem(cacheKey, JSON.stringify(cached));
        } catch (e) {}
    } catch (error) {
        console.error("Error saving response:", error);
        throw error;
    }
};

export const checkParticipantLimitReached = async (
    trainingId: string, 
    limitVal: number, 
    type: 'facilitator' | 'process', 
    targetName?: string, 
    targetSubject?: string
): Promise<boolean> => {
    try {
        const coll = collection(db, 'responses');
        let q;

        if (type === 'facilitator') {
            q = query(
                coll,
                where('trainingId', '==', trainingId),
                where('type', '==', 'facilitator'),
                where('targetName', '==', targetName),
                where('targetSubject', '==', targetSubject)
            );
        } else {
            q = query(
                coll,
                where('trainingId', '==', trainingId),
                where('type', '==', 'process')
            );
        }

        const snapshot = await getCountFromServer(q);
        return snapshot.data().count >= limitVal;
    } catch (error) {
        console.error("Error checking participant limit:", error);
        return false;
    }
};

export const deleteFacilitatorResponses = async (trainingId: string, facilitatorName: string): Promise<void> => {
    try {
        const q = query(
            collection(db, 'responses'), 
            where('trainingId', '==', trainingId),
            where('type', '==', 'facilitator')
        );
        
        const snapshot = await getDocs(q);
        if (snapshot.empty) return;

        const targetLower = facilitatorName.trim().toLowerCase();
        const batch = writeBatch(db);
        let count = 0;

        snapshot.docs.forEach((doc) => {
            const data = doc.data() as Response;
            if (data.targetName && data.targetName.trim().toLowerCase() === targetLower) {
                batch.delete(doc.ref);
                count++;
            }
        });

        if (count > 0) {
            await batch.commit();
        }
    } catch (error) {
        console.error("Error deleting facilitator responses:", error);
        throw error;
    }
};

export const renameFacilitator = async (trainingId: string, oldName: string, newName: string): Promise<void> => {
    try {
        const batch = writeBatch(db);
        const oldNameLower = oldName.trim().toLowerCase();

        const trainingRef = doc(db, 'trainings', trainingId);
        const trainingSnap = await getDoc(trainingRef);
        
        if (!trainingSnap.exists()) throw new Error("Pelatihan tidak ditemukan");
        
        const trainingData = trainingSnap.data() as Training;
        const updatedFacilitators = trainingData.facilitators.map(f => 
            f.name.trim().toLowerCase() === oldNameLower ? { ...f, name: newName } : f
        );
        
        batch.update(trainingRef, { facilitators: updatedFacilitators });

        const q = query(
            collection(db, 'responses'), 
            where('trainingId', '==', trainingId),
            where('type', '==', 'facilitator')
        );
        const snapshot = await getDocs(q);

        snapshot.docs.forEach((doc) => {
            const data = doc.data() as Response;
            if (data.targetName && data.targetName.trim().toLowerCase() === oldNameLower) {
                batch.update(doc.ref, { targetName: newName });
            }
        });

        await batch.commit();
    } catch (error) {
        console.error("Error renaming facilitator:", error);
        throw error;
    }
};

export const toggleFacilitatorVisibility = async (trainingId: string, facilitatorName: string, isHidden: boolean): Promise<void> => {
    try {
        const trainingRef = doc(db, 'trainings', trainingId);
        const trainingSnap = await getDoc(trainingRef);
        
        if (!trainingSnap.exists()) throw new Error("Pelatihan tidak ditemukan");
        
        const trainingData = trainingSnap.data() as Training;
        const targetLower = facilitatorName.trim().toLowerCase();

        const updatedFacilitators = trainingData.facilitators.map(f => 
            f.name.trim().toLowerCase() === targetLower ? { ...f, isHidden: isHidden } : f
        );
        
        await setDoc(trainingRef, { ...trainingData, facilitators: updatedFacilitators });
    } catch (error) {
        console.error("Error toggling visibility:", error);
        throw error;
    }
};

export const hideFacilitatorQuestions = async (
    trainingId: string, 
    facilitatorName: string, 
    subject: string, 
    questionIdsToHide: string[]
): Promise<void> => {
    try {
        const trainingRef = doc(db, 'trainings', trainingId);
        const trainingSnap = await getDoc(trainingRef);
        if (!trainingSnap.exists()) throw new Error("Pelatihan tidak ditemukan");
        
        const trainingData = trainingSnap.data() as Training;
        const nameLower = facilitatorName.trim().toLowerCase();
        const subjectLower = subject.trim().toLowerCase();

        const updatedFacilitators = trainingData.facilitators.map(f => {
            if (f.name.trim().toLowerCase() === nameLower && f.subject.trim().toLowerCase() === subjectLower) {
                const currentHidden = f.hiddenQuestionIds || [];
                const newHidden = Array.from(new Set([...currentHidden, ...questionIdsToHide]));
                return { ...f, hiddenQuestionIds: newHidden };
            }
            return f;
        });
        
        await setDoc(trainingRef, { ...trainingData, facilitators: updatedFacilitators });
    } catch (error) {
        console.error("Error hiding specific questions:", error);
        throw error;
    }
};

export const updateFacilitatorQuestionLabel = async (
    trainingId: string, 
    facilitatorName: string, 
    subject: string, 
    questionId: string,
    newLabel: string
): Promise<void> => {
    try {
        const trainingRef = doc(db, 'trainings', trainingId);
        const trainingSnap = await getDoc(trainingRef);
        if (!trainingSnap.exists()) throw new Error("Pelatihan tidak ditemukan");
        
        const trainingData = trainingSnap.data() as Training;
        const nameLower = facilitatorName.trim().toLowerCase();
        const subjectLower = subject.trim().toLowerCase();

        const updatedFacilitators = trainingData.facilitators.map(f => {
            if (f.name.trim().toLowerCase() === nameLower && f.subject.trim().toLowerCase() === subjectLower) {
                const currentLabels = f.customLabels || {};
                const newLabels = { ...currentLabels, [questionId]: newLabel };
                return { ...f, customLabels: newLabels };
            }
            return f;
        });
        
        await setDoc(trainingRef, { ...trainingData, facilitators: updatedFacilitators });
    } catch (error) {
        console.error("Error updating question label:", error);
        throw error;
    }
};

export const updateFacilitatorSubject = async (
    trainingId: string, 
    facilitatorName: string, 
    oldSubject: string, 
    newSubject: string
): Promise<void> => {
    try {
        if (oldSubject === newSubject) return;
        const batch = writeBatch(db);
        const nameLower = facilitatorName.trim().toLowerCase();
        const subjectLower = oldSubject.trim().toLowerCase();

        const trainingRef = doc(db, 'trainings', trainingId);
        const trainingSnap = await getDoc(trainingRef);
        if (!trainingSnap.exists()) throw new Error("Pelatihan tidak ditemukan");
        
        const trainingData = trainingSnap.data() as Training;
        
        const updatedFacilitators = trainingData.facilitators.map(f => 
            (f.name.trim().toLowerCase() === nameLower && f.subject.trim().toLowerCase() === subjectLower) 
                ? { ...f, subject: newSubject } 
                : f
        );
        
        batch.update(trainingRef, { facilitators: updatedFacilitators });

        const q = query(
            collection(db, 'responses'), 
            where('trainingId', '==', trainingId),
            where('type', '==', 'facilitator')
        );
        const snapshot = await getDocs(q);

        snapshot.docs.forEach((doc) => {
            const data = doc.data() as Response;
            if (
                data.targetName && data.targetName.trim().toLowerCase() === nameLower &&
                data.targetSubject && data.targetSubject.trim().toLowerCase() === subjectLower
            ) {
                batch.update(doc.ref, { targetSubject: newSubject });
            }
        });

        await batch.commit();
    } catch (error) {
        console.error("Error updating subject:", error);
        throw error;
    }
};

export const updateFacilitatorsOrder = async (trainingId: string, facilitators: Facilitator[]): Promise<void> => {
    try {
        const trainingRef = doc(db, 'trainings', trainingId);
        await setDoc(trainingRef, { facilitators: facilitators }, { merge: true });
    } catch (error) {
        console.error("Error updating facilitator order:", error);
        throw error;
    }
};

export const updateResponseMetadata = async (
    trainingId: string, 
    oldName: string, 
    oldSubject: string, 
    newName: string, 
    newSubject: string
): Promise<void> => {
    try {
        if (oldName === newName && oldSubject === newSubject) return;

        const q = query(
            collection(db, 'responses'),
            where('trainingId', '==', trainingId),
            where('type', '==', 'facilitator')
        );

        const snapshot = await getDocs(q);
        if (snapshot.empty) return;

        const batch = writeBatch(db);
        const oldNameLower = oldName.trim().toLowerCase();
        const oldSubjectLower = oldSubject.trim().toLowerCase();

        snapshot.docs.forEach((doc) => {
            const data = doc.data() as Response;
            if (
                data.targetName && data.targetName.trim().toLowerCase() === oldNameLower &&
                data.targetSubject && data.targetSubject.trim().toLowerCase() === oldSubjectLower
            ) {
                batch.update(doc.ref, { 
                    targetName: newName,
                    targetSubject: newSubject
                });
            }
        });

        await batch.commit();
    } catch (error) {
        console.error("Error updating response metadata:", error);
        throw error;
    }
};

export const toggleResponseCommentVisibility = async (responseId: string, questionId: string, isHidden: boolean): Promise<void> => {
    try {
        const responseRef = doc(db, 'responses', responseId);
        const responseSnap = await getDoc(responseRef);
        if (!responseSnap.exists()) return;
        
        const data = responseSnap.data() as Response;
        const currentHidden = data.hiddenAnswers || [];
        
        let newHidden = currentHidden;
        if (isHidden) {
            if (!newHidden.includes(questionId)) newHidden.push(questionId);
        } else {
            newHidden = newHidden.filter(id => id !== questionId);
        }
        
        await setDoc(responseRef, { hiddenAnswers: newHidden }, { merge: true });
    } catch (error) {
        console.error("Error toggling comment visibility:", error);
        throw error;
    }
};

// --- GLOBAL QUESTIONS (With Cache) ---

export const getGlobalQuestions = async (): Promise<GlobalQuestion[]> => {
    try {
        let cached: GlobalQuestion[] = [];
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.GLOBAL_QUESTIONS);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        getDocs(collection(db, 'global_questions'))
            .then(snapshot => {
                const fresh = snapshot.docs.map(doc => doc.data() as GlobalQuestion);
                localStorage.setItem(CACHE_KEYS.GLOBAL_QUESTIONS, JSON.stringify(fresh));
            })
            .catch(err => {});

        if (cached.length > 0) return cached;

        const snapshot = await getDocs(collection(db, 'global_questions'));
        const fresh = snapshot.docs.map(doc => doc.data() as GlobalQuestion);
        localStorage.setItem(CACHE_KEYS.GLOBAL_QUESTIONS, JSON.stringify(fresh));
        return fresh;
    } catch (error) {
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.GLOBAL_QUESTIONS);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return [];
    }
};

export const saveGlobalQuestion = async (question: GlobalQuestion): Promise<void> => {
    const cleanQuestion = sanitizeData(question);
    await setDoc(doc(db, 'global_questions', question.id), cleanQuestion);
    try {
        const gq = await getGlobalQuestions();
        const idx = gq.findIndex(q => q.id === question.id);
        if (idx >= 0) gq[idx] = question; else gq.push(question);
        localStorage.setItem(CACHE_KEYS.GLOBAL_QUESTIONS, JSON.stringify(gq));
    } catch (e) {}
};

export const deleteGlobalQuestion = async (id: string): Promise<void> => {
    await deleteDoc(doc(db, 'global_questions', id));
    try {
        const gq = await getGlobalQuestions();
        const filtered = gq.filter(q => q.id !== id);
        localStorage.setItem(CACHE_KEYS.GLOBAL_QUESTIONS, JSON.stringify(filtered));
    } catch (e) {}
};

// --- THEMES (With Cache) ---

export const getThemes = async (): Promise<TrainingTheme[]> => {
    try {
        let cached: TrainingTheme[] = [];
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.THEMES);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        getDocs(collection(db, 'themes'))
            .then(snapshot => {
                const fresh = snapshot.docs.map(doc => doc.data() as TrainingTheme);
                localStorage.setItem(CACHE_KEYS.THEMES, JSON.stringify(fresh));
            })
            .catch(err => {});

        if (cached.length > 0) return cached;

        const snapshot = await getDocs(collection(db, 'themes'));
        const fresh = snapshot.docs.map(doc => doc.data() as TrainingTheme);
        localStorage.setItem(CACHE_KEYS.THEMES, JSON.stringify(fresh));
        return fresh;
    } catch (error) {
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.THEMES);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return [];
    }
};

export const saveTheme = async (theme: TrainingTheme): Promise<void> => {
    const cleanTheme = sanitizeData(theme);
    await setDoc(doc(db, 'themes', theme.id), cleanTheme);
    try {
        const themes = await getThemes();
        const idx = themes.findIndex(t => t.id === theme.id);
        if (idx >= 0) themes[idx] = theme; else themes.push(theme);
        localStorage.setItem(CACHE_KEYS.THEMES, JSON.stringify(themes));
    } catch (e) {}
};

export const deleteTheme = async (id: string): Promise<void> => {
    await deleteDoc(doc(db, 'themes', id));
    try {
        const themes = await getThemes();
        const filtered = themes.filter(t => t.id !== id);
        localStorage.setItem(CACHE_KEYS.THEMES, JSON.stringify(filtered));
    } catch (e) {}
};

// --- CONTACTS (With Cache) ---

export const getContacts = async (): Promise<Contact[]> => {
    try {
        let cached: Contact[] = [];
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.CONTACTS);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        getDocs(query(collection(db, 'contacts'), orderBy('name')))
            .then(snapshot => {
                const fresh = snapshot.docs.map(doc => doc.data() as Contact);
                localStorage.setItem(CACHE_KEYS.CONTACTS, JSON.stringify(fresh));
            })
            .catch(err => {});

        if (cached.length > 0) return cached;

        const q = query(collection(db, 'contacts'), orderBy('name'));
        const snapshot = await getDocs(q);
        const fresh = snapshot.docs.map(doc => doc.data() as Contact);
        localStorage.setItem(CACHE_KEYS.CONTACTS, JSON.stringify(fresh));
        return fresh;
    } catch (error) {
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.CONTACTS);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return [];
    }
};

export const saveContact = async (contact: Contact): Promise<void> => {
    const cleanContact = sanitizeData(contact);
    await setDoc(doc(db, 'contacts', contact.id), cleanContact);
    try {
        const contacts = await getContacts();
        const idx = contacts.findIndex(c => c.id === contact.id);
        if (idx >= 0) contacts[idx] = contact; else contacts.push(contact);
        localStorage.setItem(CACHE_KEYS.CONTACTS, JSON.stringify(contacts));
    } catch (e) {}
};

export const deleteContact = async (id: string): Promise<void> => {
    await deleteDoc(doc(db, 'contacts', id));
    try {
        const contacts = await getContacts();
        const filtered = contacts.filter(c => c.id !== id);
        localStorage.setItem(CACHE_KEYS.CONTACTS, JSON.stringify(filtered));
    } catch (e) {}
};

// --- GUEST BOOK (With Cache) ---

export const getGuestEntries = async (): Promise<GuestEntry[]> => {
    try {
        let cached: GuestEntry[] = [];
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.GUEST_ENTRIES);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        getDocs(query(collection(db, 'guest_entries'), orderBy('timestamp', 'desc')))
            .then(snapshot => {
                const fresh = snapshot.docs.map(doc => doc.data() as GuestEntry);
                localStorage.setItem(CACHE_KEYS.GUEST_ENTRIES, JSON.stringify(fresh));
            })
            .catch(err => {});

        if (cached.length > 0) return cached;

        const q = query(collection(db, 'guest_entries'), orderBy('timestamp', 'desc'));
        const snapshot = await getDocs(q);
        const fresh = snapshot.docs.map(doc => doc.data() as GuestEntry);
        localStorage.setItem(CACHE_KEYS.GUEST_ENTRIES, JSON.stringify(fresh));
        return fresh;
    } catch (error) {
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.GUEST_ENTRIES);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return [];
    }
};

export const saveGuestEntry = async (entry: GuestEntry): Promise<void> => {
    const cleanEntry = sanitizeData(entry);
    await setDoc(doc(db, 'guest_entries', entry.id), cleanEntry);
    try {
        const entries = await getGuestEntries();
        entries.unshift(entry);
        localStorage.setItem(CACHE_KEYS.GUEST_ENTRIES, JSON.stringify(entries));
    } catch (e) {}
};

export const clearGuestEntries = async (): Promise<void> => {
    const snapshot = await getDocs(collection(db, 'guest_entries'));
    const batch = writeBatch(db);
    snapshot.docs.forEach((doc) => {
        batch.delete(doc.ref);
    });
    await batch.commit();
    localStorage.removeItem(CACHE_KEYS.GUEST_ENTRIES);
};

// --- SETTINGS (With Cache) ---

export const getSettings = async (): Promise<AppSettings> => {
    const defaultAppSettings: AppSettings = {
        waApiKey: 'EK2EfGtaTtnQxdwTnWW7',
        waBaseUrl: 'https://api.fonnte.com/send',
        waHeader: 'SIMEP - Laporan Evaluasi Otomatis --- UPT LATKESMAS MURNAJATI',
        waFooter: 'Terima kasih telah memberikan yang terbaik !\nSIMEP (Sistem Informasi Monitoring dan Evaluasi Pelatihan).',
        defaultTrainingDescription: 'Silakan isi evaluasi ini dengan objektif demi peningkatan kualitas pelatihan kami.',
        isGuestBookOpen: false,
        adminPassword: '12345',
        superAdminPassword: 'supersimep',
        deletePassword: 'adm123',
        signatureTitle: 'Kepala Seksi Penyelenggaraan Pelatihan',
        signatureName: 'MUNCUL WIYANA, S.Kep., Ns., M.Kep.',
        signatureNIP: '19710124 199703 1 004'
    };

    try {
        let cached: AppSettings | undefined = undefined;
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.SETTINGS);
            if (cachedStr) cached = JSON.parse(cachedStr);
        } catch (e) {}

        getDoc(doc(db, 'settings', 'global'))
            .then(docSnap => {
                if (docSnap.exists()) {
                    const fresh = docSnap.data() as AppSettings;
                    localStorage.setItem(CACHE_KEYS.SETTINGS, JSON.stringify(fresh));
                }
            })
            .catch(err => {});

        if (cached) return cached;

        const docRef = doc(db, 'settings', 'global');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
            const data = docSnap.data() as AppSettings;
            if (!data.waApiKey) data.waApiKey = 'EK2EfGtaTtnQxdwTnWW7';
            if (!data.waHeader || data.waHeader === 'SIMEP Report') data.waHeader = 'SIMEP - Laporan Evaluasi Otomatis --- UPT LATKESMAS MURNAJATI';
            if (!data.waFooter || data.waFooter === 'Terima Kasih') data.waFooter = 'Terima kasih telah memberikan yang terbaik !\nSIMEP (Sistem Informasi Monitoring dan Evaluasi Pelatihan).';
            if (!data.defaultTrainingDescription || data.defaultTrainingDescription === 'Silakan isi evaluasi.') data.defaultTrainingDescription = 'Silakan isi evaluasi ini dengan objektif demi peningkatan kualitas pelatihan kami.';
            localStorage.setItem(CACHE_KEYS.SETTINGS, JSON.stringify(data));
            return data;
        }
        return defaultAppSettings;
    } catch (error) {
        try {
            const cachedStr = localStorage.getItem(CACHE_KEYS.SETTINGS);
            if (cachedStr) return JSON.parse(cachedStr);
        } catch (e) {}
        return defaultAppSettings;
    }
};

export const saveSettings = async (settings: AppSettings): Promise<void> => {
    const cleanSettings = sanitizeData(settings);
    await setDoc(doc(db, 'settings', 'global'), cleanSettings);
    localStorage.setItem(CACHE_KEYS.SETTINGS, JSON.stringify(cleanSettings));
};

// --- DANGEROUS: RESET ALL ---
export const resetApplicationData = async (): Promise<void> => {
    const collections = ['trainings', 'responses', 'contacts', 'themes', 'guest_entries'];
    
    for (const colName of collections) {
        const snapshot = await getDocs(collection(db, colName));
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
            batch.delete(doc.ref);
        });
        await batch.commit();
    }
    localStorage.removeItem(RESPONDENT_HISTORY_KEY);
    Object.values(CACHE_KEYS).forEach(key => localStorage.removeItem(key));
};

// --- RESPONDENT HISTORY ---

export const getRespondentHistory = (trainingId: string): string[] => {
    try {
        const histStr = localStorage.getItem(RESPONDENT_HISTORY_KEY);
        if (!histStr) return [];
        const hist = JSON.parse(histStr);
        return hist[trainingId] || [];
    } catch (e) {
        return [];
    }
};

export const saveRespondentHistory = (trainingId: string, facilitatorId: string): void => {
    try {
        const histStr = localStorage.getItem(RESPONDENT_HISTORY_KEY);
        let hist = histStr ? JSON.parse(histStr) : {};
        
        if (!hist[trainingId]) {
            hist[trainingId] = [];
        }
        
        if (!hist[trainingId].includes(facilitatorId)) {
            hist[trainingId].push(facilitatorId);
            localStorage.setItem(RESPONDENT_HISTORY_KEY, JSON.stringify(hist));
        }
    } catch (e) {
        console.error("Failed to save history locally", e);
    }
};

// --- EXPORT/IMPORT (JSON Backup) ---
export const exportAllData = async (): Promise<string> => {
    const [trainings, responses, globalQuestions, contacts, themes, guestEntries, settings] = await Promise.all([
        getTrainings(),
        getDocs(collection(db, 'responses')).then(s => s.docs.map(d => d.data())),
        getGlobalQuestions(),
        getContacts(),
        getThemes(),
        getGuestEntries(),
        getSettings()
    ]);

    const data = {
        trainings,
        responses,
        globalQuestions,
        contacts,
        themes,
        guestEntries,
        settings,
        exportedAt: new Date().toISOString(),
        version: '4.0-firebase'
    };
    return JSON.stringify(data, null, 2);
};

export const importAllData = async (jsonString: string): Promise<boolean> => {
    try {
        const data = JSON.parse(jsonString);
        if (!data.trainings) throw new Error('Format data tidak valid');
        
        const batchSize = 500;
        let batch = writeBatch(db);
        let count = 0;

        const commitBatch = async () => {
            await batch.commit();
            batch = writeBatch(db);
            count = 0;
        };

        const addToBatch = async (col: string, item: any) => {
            const cleanItem = sanitizeData(item);
            batch.set(doc(db, col, item.id), cleanItem);
            count++;
            if (count >= batchSize) await commitBatch();
        };

        if(data.trainings) for(const i of data.trainings) await addToBatch('trainings', i);
        if(data.responses) for(const i of data.responses) await addToBatch('responses', i);
        if(data.globalQuestions) for(const i of data.globalQuestions) await addToBatch('global_questions', i);
        if(data.contacts) for(const i of data.contacts) await addToBatch('contacts', i);
        if(data.themes) for(const i of data.themes) await addToBatch('themes', i);
        if(data.guestEntries) for(const i of data.guestEntries) await addToBatch('guest_entries', i);
        if(data.settings) batch.set(doc(db, 'settings', 'global'), sanitizeData(data.settings));

        if (count > 0) await commitBatch();
        
        // Clear caches so fresh data is loaded
        Object.values(CACHE_KEYS).forEach(key => localStorage.removeItem(key));

        return true;
    } catch (error) {
        console.error('Import failed:', error);
        return false;
    }
};
