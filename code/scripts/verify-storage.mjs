import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
const required = ['SUPABASE_URL','SUPABASE_SECRET_KEY','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'];
if (required.some(key => !process.env[key])) throw Error('Load the two local environment files first.');
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, options);
const anon = createClient(process.env.SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, options);
const path = `verification/${crypto.randomUUID()}.jpg`;
const image = readFileSync('scripts/.tmp/storage-verification.jpg');
let uploaded = false;
try {
  const { error: upload } = await admin.storage.from('detections').upload(path, image, { contentType: 'image/jpeg' });
  if (upload) throw Error('Verification fixture upload failed.');
  uploaded = true;
  const { data: signed, error: signing } = await admin.storage.from('detections').createSignedUrl(path, 30);
  if (signing) throw Error('Creating a private signed URL failed.');
  const fetched = await fetch(signed.signedUrl);
  if (!fetched.ok || !Buffer.from(await fetched.arrayBuffer()).equals(image)) throw Error('Signed download did not match the fixture.');
  const { data: exposed } = anon.storage.from('detections').getPublicUrl(path);
  if ((await fetch(exposed.publicUrl)).ok) throw Error('The private image was accessible publicly.');
  const { error: anonymousSigning } = await anon.storage.from('detections').createSignedUrl(path, 30);
  if (!anonymousSigning) throw Error('Anonymous user unexpectedly created an image access URL.');
  console.log('Storage checks passed: worker upload, signed download, blocked public access and blocked anonymous signing.');
} finally {
  if (uploaded) {
    const { error } = await admin.storage.from('detections').remove([path]);
    if (error) throw Error('Could not remove the owned verification fixture.');
    console.log('Removed the temporary Storage verification fixture.');
  }
}
