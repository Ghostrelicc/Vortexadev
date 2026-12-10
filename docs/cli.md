# Admin CLI

```bash
vortexa                 # interactive menu
vortexa status          # services, release, authenticity
vortexa version         # installed vs. latest release
vortexa update          # update to the latest official release
vortexa update-nodes    # push the update to the whole fleet
vortexa restart         # restart the stack
vortexa repair          # re-apply services and nginx config
vortexa logs            # tail panel / agent logs
vortexa backup          # back up config + database
vortexa set-domain      # change the panel hostname (re-issues TLS)
vortexa set-path        # change the secret panel path
vortexa reset-user      # change the admin username
vortexa reset-pass      # change / regenerate the admin password
vortexa maintenance on  # show the maintenance page
vortexa uninstall       # remove everything
```

The CLI is the only update path — updates cannot be triggered from the web UI.
