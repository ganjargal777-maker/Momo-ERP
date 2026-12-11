# MOMO ERP backup scope ба restore — 2026-12-11

**Fresh selected-schema backup → isolated restore/integrity → metadata rollback PASS. Production rollout NO-GO хэвээр.**

## Өөрчлөлт

Энэ isolatedbranch нь10ea86a baseline дээр өмнө reviewed/tested байсан Dec10backup tooling-ийн10script+8synthetic testийг exact source/hash manifest-аар авч versioncontrol-д оруулахад бэлтгэсэн. Original dirtyERP/source checkout болон бусадагентийн UI өөрчлөлтийг өөрчлөөгүй. Шинэbusiness/UI/migrationcode нэмээгүй.

- audit-backup-coverage: fixed approvedapplication schemas-д **momo_employee_private**-ийг нэмсэн. Current productioncatalog postgresowner/5tables31functions, existingemployeeportal migration SHA2560fddd143…b01418-тай тулгасан. Knownscope7application+Auth+history=9; unknownschema/Vault автоматаар зөвшөөрөхгүй.
- consistentcapture: existing documentedSupabaseCLI account auth → managedread-onlyloginrole, TTL≤300sec, exactproject lxjkkqypiwnnrjmnpick,5432/verifyfullTLS, owner-onlyprivatefile guards. Native17.12 singlepgdump/exportedsnapshot; SQLprojections samearchive-аас offline үүснэ. Passwordreset/custompermissiongrant/productionDDL байхгүй.
- canonicalACL/compatibility/rowretention/combinedrestore: selectedapp/Auth/history archive recovery, explicitAuthoptin, owner-onlyoutsideGit, ownedDockerfixture networknone/noports.
- local-social-docker: arbitraryPostgreSQLERRORtext-ийг хассан; privatecustomer data агуулж болох stderr/stdout/args/spawn/cause оронд closedstaticstage/code, boundednumericexit л гаргана. Regression ньdoublequotes/unquotedRAISE/FKdetail/stdout/spawn/status болон message/stack/JSON/inspect-ийг шалгана.

## Шалгалт

| Шалгалт | PASS | FAIL | SKIP |
| --- | ---: | ---: | ---: |
| ImportedDec10baseline, privatefilesystem+actualsyntheticPG17 |64|0|0|
| Employeecoverage+privacy final targeted suite, actualsyntheticPG17 |66|0|0|
| Full isolatedcheckout default Node regression |303|0|8|

НайманdefaultSKIP-ийн6backupoptin-ийг дээрх66-д тусад нь ажиллуулсан; үлдсэн2outside-scopeDBoptin энэ backup-onlyөөрчлөлтөд дахин ажиллуулаагүй. Coverage-ийг хооронд нэмж өвөрмөцтестийн тоо гэж нэрлэхгүй. Source/GUI build өөрчлөөгүй тул productionbuild/deploy хийгээгүй.

Commands: cleanallowlistedchildenvironment-д node --test --test-reporter=tap test/*.test.mjs; backup-related8testfile-ийг existingprivateFS/nativePG17/Dockeroptin-тай; actualcapture helper-ийн --preflight дараа --execute --profile production-cli-temporary --expected-project-ref lxjkkqypiwnnrjmnpick --expected-host db.lxjkkqypiwnnrjmnpick.supabase.co ба зөвхөн owner-privatepath arguments. Credential values arguments/log/Git-д ороогүй.

## Бодит шинэ backup

2026-12-11T05:38:35.946Z:9schemas,102tables,921rows; app74/700rows, realAuth27/185rows, history1/36rows. Sourcecount/exportedsnapshot/onearchive verified; archiveSHA25662e3795407ac502e0330c5b222fd0506ba1ff3c0faa16519f60497d4e4815324. Owner-onlyimmutablecapture ба7artifact outsideGit.

Main network-none restore PASS:101app+Auth tables all-column/multiplicity HMAC retention; history тусад нь1table/all6columns transactionrollback+archiverecovery PASS, normalizationгүй.190FKvalidated; combinedrealAuthprobe12×2PASS, combinedrestore-дAuthstub0 (separate appbaseline5syntheticstubs-ийг бодитAuthproofтой андуурахгүй).

ExistingBot20261210121546message_metadata SQL-г зөвхөн isolatedfreshrestoredDB дотор BEGIN/apply/assert/ROLLBACK ажиллуулав. Function oldhash51c3c7…ce0e → new0ba6f7…ada5 → old; owner/ACL/securityattrs болон102tablecounts ижил. ProductionSQLmigration хийгээгүй.

Initialcapture FAILunapprovedschema ба one-offlocalquery4096argbound stops хадгалагдсан; fixednamed schema review болон privateSQLfile transport-оор зассан, guardсулруулаагүй.4expiredDBcredentialfilesscrubbed;4ownedcontainersremoved/TEMP0; rootmetadata rechecktemporaryroleexpired+activeconnections0.

## Хязгаар ба дараа

Энэ нь selectedlogicalapplication/Auth/history backup. Storageobjectbytes, Realtime/Vault/providerconfig/fullcluster/PITR/hostedAuthbehavior-ийг батлаагүй. Local-onlymigrationfilenames нь remoteversionmapping өөр байж болох тул dbpush/reset/repair хийж дахинapply хийхгүй.

ProdKhoroPagecanonicalbinding0/disconnected, gateway503user_disabled; MetaexactApp/Page/token/pages_messaginggrantPASS. FreshlegacyRenderSQLitebackup нь HTTPstate/CSV-ээр бүрдэхгүй; шинэ түрSSHauthorization хэрэгтэй. ШинэSSHkey зөвхөн localowner-only хэлбэрээр бэлтгэгдсэн, Render-д нэмээгүй. Productioncutover, Meta send, auto reply, paidservices хийгээгүй.

Sourcecodefeaturebranch: codex/backup-employee-schema-20261211; merge/deploy хийхгүй. Commit/push hash-ийг finalreport-оор баталгаажуулна. [Freshreceipt](docs/evidence/backup-employee-20261211/fresh-production-backup-restore.json), [defaultregression](docs/evidence/backup-employee-20261211/full-regression.json).

Commit check-ийн3EOFblankline-г execution-ээс хойш л цэвэрлэсэн; behavior өөрчлөгдөөгүй, originalexecutionhash хадгалж шинэcommit-workinghash-ийг тусад нь бүртгэсэн. Relatedunit13PASS0FAIL2optinSKIP (тэр2 нь өмнөх66-д гүйцэтгэсэн). Нотолгоо: docs/evidence/backup-employee-20261211/post-execution-eof-normalization.json.
