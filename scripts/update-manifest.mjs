// Metadata only. The Tauri CLI signs the installer; no private key enters this file.
export function updateManifest({version,filename,signature,notes=''}) {
 if(!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version))throw Error('Invalid update version.');
 if(!/^[A-Za-z0-9_.+-]+-setup\.exe$/.test(filename))throw Error('Invalid installer filename.');
 const decoded=Buffer.from(signature.trim(),'base64').toString('utf8');
 const comment=decoded.split('\n').find(line=>line.startsWith('trusted comment: '))?.slice('trusted comment: '.length);
 if(!comment?.split('\t').includes(`version:${version}`))throw Error('The signature must include this release version. Use the pinned Tauri CLI.');
 return {version,notes:notes||`TX ${version}. Release details: https://github.com/jhereeDev/tx/releases/tag/v${version}`,platforms:{'windows-x86_64':{signature:signature.trim(),url:`https://github.com/jhereeDev/tx/releases/download/v${version}/${encodeURIComponent(filename)}`}}};
}
