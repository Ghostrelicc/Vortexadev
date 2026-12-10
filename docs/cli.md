# Admin CLI

```bash
vortexa                 # interactive menu
vortexa status          # services, release, authenticity
vortexa version         # installed vs. latest release
vortexa update          # back up and update to the latest official commit
vortexa update-nodes    # push the update to the whole fleet
vortexa restart         # restart the stack
vortexa repair          # re-apply services and nginx config
vortexa logs            # tail panel / agent logs
vortexa backup          # back up config + database
vortexa doctor          # check the panel without changing it
vortexa doctor --repair # check and repair the panel
vortexa node status     # show the panel and local node service status
vortexa node update ID  # update one node
vortexa account list 50 # list account metadata without credentials
vortexa account --help # show usage
vortexa set-domain      # change the panel hostname (re-issues TLS)
vortexa set-path        # change the secret panel path
vortexa reset-user      # change the admin username
vortexa reset-pass      # change / regenerate the admin password
vortexa maintenance on  # show the maintenance page
vortexa uninstall       # remove everything
```

The CLI is the only update path — updates cannot be triggered from the web UI.

Node agent 3.0.0 uses the SSH login format `newbarnd-username`. Update the panel first, then update every SSH node and redistribute SSH connection profiles. Existing profiles require the new login.
